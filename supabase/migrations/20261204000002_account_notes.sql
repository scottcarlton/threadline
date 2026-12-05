-- SCO-228: account notes become a shared, running log instead of one text
-- field on accounts.
--
-- An account is shared context between a brand org and the rep orgs it is
-- connected to, so a note written on either side has to be readable on the
-- other. The single accounts.notes column could only hold one voice and was
-- overwritten on every edit. account_notes keeps each note as its own row,
-- with who wrote it and from which org.
--
-- Read mirrors the org-side accounts SELECT policies:
--   * the owning org (is_org_member on accounts),
--   * a rep org with an active connection to the owning brand org
--     (20260418000012_rep_sees_connected_brand_accounts.sql),
--   * a brand org the account is federated to via federated_account_links
--     (20260411000002_federation_infrastructure.sql, "Brand sees federated
--     accounts").
-- get_connected_org_ids() is deliberately not used: it is symmetric and would
-- let a brand org read notes on every rep account.
--
-- Buyers read the account but never its notes, which are internal to the
-- selling side. That holds because no arm grants through account_users or
-- get_buyer_account_ids(), the only route a buyer has to an account. There is
-- no is_buyer_user() clause on purpose: it would also hide every note from an
-- org member who happens to be a buyer somewhere else.
--
-- organization_id is the account's owning org, copied in by a trigger so the
-- policies stay single-table predicates. source_org_id is the org the author
-- wrote from, which is not always the owning org.

-- ============================================================
-- Table
-- ============================================================
-- btrim with no second argument strips spaces only, so a body of newlines or
-- tabs would count as text. The check, the backfill and the RPC all trim the
-- same set so a blank note can never slip in and a non-blank one is never
-- rejected by one and accepted by another.
create table public.account_notes (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_org_id uuid not null references public.organizations(id),
  author_id uuid null references public.profiles(id) on delete set null,
  body text not null check (char_length(btrim(body, E' \t\r\n')) between 1 and 5000),
  created_at timestamptz not null default now()
);

create index account_notes_account_id_created_at_idx
  on public.account_notes (account_id, created_at desc);

-- ============================================================
-- organization_id comes from the account, never from the caller
-- ============================================================
-- SECURITY DEFINER so the lookup does not depend on the caller's view of
-- accounts. Any caller-supplied organization_id is overwritten.
create or replace function public.account_notes_set_org()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  select a.organization_id into new.organization_id
    from public.accounts a
   where a.id = new.account_id;

  if not found then
    raise exception 'Account % does not exist', new.account_id
      using errcode = 'foreign_key_violation';
  end if;

  return new;
end;
$$;

-- Trigger-only. Supabase grants EXECUTE to anon and authenticated directly,
-- so name the roles (see tests/rls/definer-grants.test.ts).
revoke execute on function public.account_notes_set_org() from public, anon, authenticated;

create trigger account_notes_set_org
  before insert on public.account_notes
  for each row execute function public.account_notes_set_org();

-- ============================================================
-- RLS
-- ============================================================
alter table public.account_notes enable row level security;

-- Buyers are excluded because no arm below grants through account_users.
create policy "Account notes follow account visibility"
  on public.account_notes for select
  using (
    organization_id in (select get_user_org_ids())
    or organization_id in (
      select oc.brand_org_id from public.org_connections oc
       where oc.rep_org_id in (select get_user_org_ids())
         and oc.status = 'active'
    )
    or account_id in (
      select fal.account_id from public.federated_account_links fal
       where fal.target_org_id in (select get_user_org_ids())
    )
  );

-- The same three visibility arms as SELECT, evaluated against the org the
-- note is written from, so a caller cannot borrow one org's visibility while
-- claiming another as the source. The trigger has already set
-- organization_id by the time this check runs.
--
-- Columns are qualified with account_notes on purpose: federated_account_links
-- has its own source_org_id, and an unqualified reference inside that
-- subquery binds to it instead of to the note.
create policy "Non-guests add account notes as themselves"
  on public.account_notes for insert
  with check (
    account_notes.author_id = auth.uid()
    and account_notes.source_org_id in (
      select om.organization_id from public.organization_members om
       where om.profile_id = auth.uid()
         and om.role <> 'guest'
    )
    and (
      account_notes.organization_id = account_notes.source_org_id
      or account_notes.organization_id in (
        select oc.brand_org_id from public.org_connections oc
         where oc.rep_org_id = account_notes.source_org_id
           and oc.status = 'active'
      )
      or account_notes.account_id in (
        select fal.account_id from public.federated_account_links fal
         where fal.target_org_id = account_notes.source_org_id
      )
    )
  );

-- No UPDATE policy: a note is never edited, only deleted by its author.
create policy "Authors delete their own account notes"
  on public.account_notes for delete
  using (author_id = auth.uid());

-- ============================================================
-- Backfill from accounts.notes
-- ============================================================
-- Each existing note becomes the account's first entry. The author is
-- unknown, so author_id stays null and the owning org is the source.
insert into public.account_notes (
  account_id, organization_id, source_org_id, author_id, body, created_at
)
select
  a.id,
  a.organization_id,
  a.organization_id,
  null,
  left(btrim(a.notes, E' \t\r\n'), 5000),
  coalesce(a.created_at, now())
from public.accounts a
where nullif(btrim(a.notes, E' \t\r\n'), '') is not null;

-- ============================================================
-- create_account_with_locations: notes field becomes the first note
-- ============================================================
-- Same signature, same SECURITY INVOKER contract as
-- 20261020000001_create_account_with_locations.sql. It no longer writes
-- accounts.notes. On a real insert (never on replay) a non-blank notes value
-- becomes the account's first note, written as the caller from p_org_id, so
-- the account_notes INSERT policy still applies.
create or replace function public.create_account_with_locations(
  p_account_id uuid,
  p_org_id uuid,
  p_account jsonb,
  p_locations jsonb default '[]'::jsonb
)
returns table (account_id uuid, inserted boolean)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_note text := nullif(btrim(p_account->>'notes', E' \t\r\n'), '');
begin
  if p_account_id is null or p_org_id is null then
    raise exception 'Account id and organization id are required'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into public.accounts (
    id, organization_id, business_name, website, phone,
    address_line1, address_line2, city, state, zip,
    contact_first_name, contact_last_name, contact_email, contact_phone,
    payment_preference
  ) values (
    p_account_id,
    p_org_id,
    p_account->>'business_name',
    nullif(p_account->>'website', ''),
    nullif(p_account->>'phone', ''),
    nullif(p_account->>'address_line1', ''),
    nullif(p_account->>'address_line2', ''),
    nullif(p_account->>'city', ''),
    nullif(p_account->>'state', ''),
    nullif(p_account->>'zip', ''),
    nullif(p_account->>'contact_first_name', ''),
    nullif(p_account->>'contact_last_name', ''),
    nullif(p_account->>'contact_email', ''),
    nullif(p_account->>'contact_phone', ''),
    nullif(p_account->>'payment_preference', '')
  )
  on conflict (id) do nothing;

  if not found then
    if exists (
      select 1 from public.accounts a
       where a.id = p_account_id and a.organization_id = p_org_id
    ) then
      return query select p_account_id, false;
      return;
    end if;
    raise exception 'Account id is already in use'
      using errcode = 'unique_violation';
  end if;

  insert into public.account_locations (
    id, account_id, organization_id, label, is_default, sort_order,
    address_line1, address_line2, city, state, zip, phone,
    contact_first_name, contact_last_name, contact_email
  )
  select
    coalesce(nullif(l->>'id', '')::uuid, gen_random_uuid()),
    p_account_id,
    p_org_id,
    l->>'label',
    coalesce((l->>'is_default')::boolean, false),
    coalesce((l->>'sort_order')::int, 0),
    nullif(l->>'address_line1', ''),
    nullif(l->>'address_line2', ''),
    nullif(l->>'city', ''),
    nullif(l->>'state', ''),
    nullif(l->>'zip', ''),
    nullif(l->>'phone', ''),
    nullif(l->>'contact_first_name', ''),
    nullif(l->>'contact_last_name', ''),
    nullif(l->>'contact_email', '')
  from jsonb_array_elements(coalesce(p_locations, '[]'::jsonb)) as l;

  if v_note is not null then
    insert into public.account_notes (account_id, source_org_id, author_id, body)
    values (p_account_id, p_org_id, auth.uid(), v_note);
  end if;

  return query select p_account_id, true;
end;
$$;

-- CREATE OR REPLACE keeps the existing grants; restated so this file stands
-- on its own.
revoke execute on function public.create_account_with_locations(uuid, uuid, jsonb, jsonb)
  from public, anon;
grant execute on function public.create_account_with_locations(uuid, uuid, jsonb, jsonb)
  to authenticated, service_role;

-- ============================================================
-- accounts.notes stays for now
-- ============================================================
-- The column is not dropped here. Code deployed before this migration still
-- reads and writes it, so dropping it in the same release would break that
-- code mid-deploy. Nothing in the new code reads or writes it. A follow-up
-- migration, run after this release is deployed, re-backfills any rows whose
-- accounts.notes changed since this backfill and then drops the column.
