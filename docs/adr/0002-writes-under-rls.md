# ADR-0002: Put user writes back under RLS

**Status:** Proposed
**Date:** 2026-12-09
**Deciders:** Scott Carlton
**Related:** ADR-0001 (federation model), `docs/brd/permissions-implementation-map.md`, `tests/rls/admin-bypass.test.ts`

## Context

In April 2026, on `@supabase/ssr` 0.10.0, writes through the per-request client (`locals.supabase`) failed RLS: inside the policy, `auth.uid()` was NULL, so checks such as `get_user_role(organization_id)` rejected even admins. The workaround was recorded as temporary ("until either `@supabase/ssr` is pinned to a working version or `setSession()` is called explicitly per request in hooks"): do writes with the service-role client (`supabaseAdmin`) behind an app-layer role check.

It never got revisited, and it became a project rule. CLAUDE.md says "Inserts go through `supabaseAdmin` with an app-layer role check, because `@supabase/ssr` drops the JWT on writes." Code comments repeat it (for example `20260709000001_store_signup.sql`, and the `apply_line_ops` migration, which exists partly to restore audit attribution lost under service role).

Where that left us (measured 2026-12-09):

- **207 files** use `supabaseAdmin`. That's the bypass inventory in `tests/rls/admin-bypass.test.ts`.
- About **248 writes** go through `supabaseAdmin`, against about **46 writes** through the user's client.
- RLS is enabled on **85 tables**. **19** have no insert policy and **25** have no update policy. Some of those are closed to users on purpose; others are probably just unmaintained, because nothing exercised them.
- For most writes, **the database isn't the last line of defence**. Correctness depends on every one of about 200 call sites getting its hand-written ownership check right. Several past security tickets (SCO-165, SCO-166, SCO-171, SCO-172) were exactly that check missing or too loose.
- Under service role, `auth.uid()` is NULL inside triggers. So audit triggers fall back to guessing the actor. That's what `apply_line_ops` works around.

**The premise no longer holds.** On the current stack (`@supabase/ssr` 0.10.3, `@supabase/supabase-js` 2.120), tested against local Supabase on 2026-12-09:

1. A client built the way `hooks.server.ts` builds it (`createServerClient` over cookies, then `getUser()` and `getSession()`) **inserted and updated** an `accounts` row under the `get_user_role(...)` insert and update policies, and `get_user_role` saw the user as `owner`.
2. Through the running app, `POST /api/appointments` (which inserts via `locals.supabase`) **succeeded** for an org owner and recorded `created_by`.
3. The same request as a **guest was refused by RLS** ("new row violates row-level security policy"), and nothing was written. So RLS is enforcing writes through the user client, not bypassing them.

We don't know whether 0.10.0 had a real bug or the April hooks setup did something since changed. Either way, the problem doesn't reproduce now.

## Decision

**User-initiated writes go through the user's own client (`locals.supabase`) and are authorized by RLS.** The app-layer checks stay as early, friendly errors, but they're no longer the only guard.

`supabaseAdmin` is reserved for writes that **have no user, or have to act beyond the user's own rights by design**:

- webhooks (Stripe, email intake), scheduled jobs, and Program/AI background work with no session
- auth and invitation flows, where the user isn't a member yet (accepting an invite, creating an org in onboarding)
- the public share-link page and other unauthenticated routes
- cross-tenant writes a policy can't express, such as the other side of a federation link
- writes to tables that are closed to users on purpose (`organization_subscriptions`, `report_share_links`, the audit log)

**Multi-statement writes that must be atomic** use a `security invoker` Postgres function (RPC) called through the user client. RLS still applies to each statement and `auth.uid()` is the real user. Use `security definer` only when the function has to cross a policy, and then it re-checks the caller itself.

The switch is **incremental**: new code follows this ADR now; existing call sites move over table by table, as described under Consequences.

## Options considered

### Option A: Keep the status quo (service role plus app-layer checks)

| Dimension        | Assessment                                                                           |
| ---------------- | ------------------------------------------------------------------------------------ |
| Complexity       | Low now, rising: every new write needs its own hand-written check                    |
| Cost             | No migration work                                                                    |
| Security         | Weakest. One missed check is a cross-tenant leak or write, with no database backstop |
| Team familiarity | High: it's the current habit                                                         |

**Pros:** no change; no policy work.
**Cons:** RLS write policies keep rotting; `auth.uid()` stays NULL in triggers, so audit attribution keeps needing workarounds; the bypass inventory keeps growing; the rule rests on a bug that no longer reproduces.

### Option B: Writes through the user client under RLS (chosen)

| Dimension        | Assessment                                                                       |
| ---------------- | -------------------------------------------------------------------------------- |
| Complexity       | Medium: each moved write needs its table's policies checked and tested           |
| Cost             | A migration effort spread over normal ticket work, plus writing missing policies |
| Security         | Strongest: the database enforces the same rule whatever the app code does        |
| Team familiarity | Medium: Supabase's documented model; the RLS suite already exists                |

**Pros:** defence in depth; real `auth.uid()` in triggers and audit; a smaller bypass surface to review; policies become live and tested.
**Cons:** policies have to be right before a write moves, or the write starts failing; RLS refusals need turning into proper 403s (today they come back as raw 500s); a few writes can't be expressed in policy and stay on service role.

### Option C: Route every write through `security definer` RPCs

| Dimension        | Assessment                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------ |
| Complexity       | High: every write becomes SQL in a migration                                                                       |
| Cost             | Large rewrite; logic moves out of TypeScript                                                                       |
| Security         | Strong if every function checks the caller; weak if one forgets, the same failure mode as Option A, moved into SQL |
| Team familiarity | Low                                                                                                                |

**Pros:** atomic by default; one place per operation.
**Cons:** definer functions bypass RLS, so each one is its own hand-written check; slower to change and harder to test than TypeScript; it moves the problem rather than removing it.

## Trade-off analysis

Option A is cheapest today and most expensive over time. Its security depends on hand-checks at about 200 call sites, and four recent tickets show those checks get missed. Option C swaps TypeScript checks for SQL checks without adding a backstop. Option B is the only one where the database independently enforces who can write what, and the 2026-12-09 tests show it works on the current stack. Its cost (fixing policies, mapping refusals to 403s) falls on work we're doing anyway: each table moves when a ticket touches it, with the RLS suite proving it before merge. We keep Option C's one real benefit, atomic multi-step writes, by using `security invoker` RPCs where needed.

## Consequences

**Easier**

- A missing app-layer check no longer means a cross-tenant write; RLS refuses it.
- Audit triggers see the real actor. Workarounds like `apply_line_ops`'s attribution fix stop being needed for new code.
- The bypass inventory shrinks toward the genuine no-user cases, so each remaining entry is worth reviewing.

**Harder**

- Moving a write means first confirming its table's insert, update and delete policies match the Roles & Access matrix, and covering them in `tests/rls/`.
- Endpoints have to turn RLS refusals (Postgres `42501`, "violates row-level security policy") into a 403 with a clear message instead of a raw 500. One shared helper should handle it.
- A write that fails policy now fails, where before it silently succeeded under service role. That's the point, but expect some fallout as policies get exercised for the first time.

**Revisit**

- Whether `@supabase/ssr` writes ever fail again. A regression test (below) makes that loud rather than silent.
- The 19 tables without insert policies and 25 without update policies: label each as either closed on purpose (documented in the permissions map) or missing a policy (to fix).

## Action items

1. [ ] Add an RLS regression test: a user-client insert succeeds for an allowed role and is refused for a guest, run through the same client construction as `hooks.server.ts`. It fails loudly if the April bug comes back.
2. [ ] Update CLAUDE.md "Server data access": user writes go through `locals.supabase` under RLS; `supabaseAdmin` only for the cases listed in this ADR, still with a server-derived ownership check.
3. [ ] Add a shared helper that maps RLS refusals to 403, and use it in moved endpoints. `POST /api/appointments` returns a raw 500 today.
4. [ ] Audit the 19 tables without insert policies and 25 without update policies. Mark each as closed on purpose or missing a policy in `docs/brd/permissions-implementation-map.md` §A.3.
5. [ ] Migrate incrementally: when a ticket touches a write, move it to `locals.supabase`, check its policies, add RLS tests, and drop it from the bypass inventory if the file has no admin use left. Start with the highest-risk tenant writes: orders and order lines, accounts, members and invitations, and connections.
6. [ ] Track the migration as a Linear epic with one ticket per table group, so progress shows in the shrinking bypass inventory.
