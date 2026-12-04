-- Let a user delete a conversation from the assistant's recents list.
--
-- Deletion is soft: deleted_at is set and the row stays, so the Undo toast can
-- bring it back and the usage and feedback rows that point at it keep their
-- link. Every read in src/lib/server/ai-conversations.ts filters on
-- deleted_at is null; those reads run through the admin client, so the filter
-- lives there rather than in a policy.
--
-- The existing UPDATE policy (profile_id = auth.uid()) already covers setting
-- and clearing the column. Still no DELETE policy: nothing hard-deletes.

alter table public.ai_conversations
	add column if not exists deleted_at timestamptz;

-- The recents list only ever reads live rows.
drop index if exists public.ai_conversations_profile_recent_idx;
create index ai_conversations_profile_recent_idx
	on public.ai_conversations (profile_id, updated_at desc)
	where deleted_at is null;
