import { supabaseAdmin } from '$lib/server/supabase';
import type { AccountAccess } from './account-access';

export type AccountNoteView = {
	id: string;
	body: string;
	createdAt: string;
	authorId: string | null;
	authorName: string | null;
	sourceOrgId: string;
	sourceOrgName: string;
	fromOtherOrg: boolean;
};

/**
 * Own-org accounts stamp the account's own org (an Nx-BLSR active org may
 * differ from the owning brand-org). Federated accounts use the active org.
 */
export function noteSourceOrgId(access: AccountAccess, activeOrgId: string): string {
	return access.isOwnOrg ? access.accountOrgId : activeOrgId;
}

type Joined<T> = T | T[] | null | undefined;

function first<T>(v: Joined<T>): T | null {
	return (Array.isArray(v) ? v[0] : v) ?? null;
}

/** Call only after resolveAccountAccess has passed for this account. */
export async function loadAccountNotes(
	accountId: string,
	viewerOrgIds: string[]
): Promise<AccountNoteView[]> {
	const { data, error } = await supabaseAdmin
		.from('account_notes')
		.select(
			'id, body, created_at, author_id, source_org_id, profiles:author_id(display_name), organizations:source_org_id(name)'
		)
		.eq('account_id', accountId)
		.order('created_at', { ascending: false });
	if (error) {
		console.error('[account-notes] load failed', { accountId, error: error.message });
		return [];
	}
	if (!data) return [];

	const rows = data as unknown as Array<{
		id: string;
		body: string;
		created_at: string;
		author_id: string | null;
		source_org_id: string;
		profiles: Joined<{ display_name?: string | null }>;
		organizations: Joined<{ name?: string | null }>;
	}>;

	return rows.map((r) => ({
		id: r.id,
		body: r.body,
		createdAt: r.created_at,
		authorId: r.author_id,
		authorName: first(r.profiles)?.display_name ?? null,
		sourceOrgId: r.source_org_id,
		sourceOrgName: first(r.organizations)?.name ?? '',
		fromOtherOrg: !viewerOrgIds.includes(r.source_org_id)
	}));
}

export async function addAccountNote(input: {
	accountId: string;
	authorId: string;
	sourceOrgId: string;
	body: string;
}): Promise<{ ok: true } | { ok: false }> {
	const { error } = await supabaseAdmin.from('account_notes').insert({
		account_id: input.accountId,
		author_id: input.authorId,
		source_org_id: input.sourceOrgId,
		body: input.body
	});
	if (error) {
		console.error('[account-notes] insert failed', {
			accountId: input.accountId,
			error: error.message
		});
		return { ok: false };
	}
	return { ok: true };
}

/** Only the author may delete. Returns ok false when no row matched. */
export async function deleteAccountNote(
	noteId: string,
	accountId: string,
	authorId: string
): Promise<{ ok: boolean }> {
	const { data, error } = await supabaseAdmin
		.from('account_notes')
		.delete()
		.eq('id', noteId)
		.eq('account_id', accountId)
		.eq('author_id', authorId)
		.select('id');
	if (error) {
		console.error('[account-notes] delete failed', { accountId, noteId, error: error.message });
		return { ok: false };
	}
	return { ok: (data ?? []).length > 0 };
}
