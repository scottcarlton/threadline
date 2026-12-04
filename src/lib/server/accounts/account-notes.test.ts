import { describe, it, expect, vi, beforeEach } from 'vitest';

const selectResult = vi.fn();
const deleteResult = vi.fn();
const insertResult = vi.fn();

const eqCalls: Array<[string, unknown]> = [];
const selectChain: Record<string, unknown> = {};
selectChain.select = vi.fn(() => selectChain);
selectChain.eq = vi.fn(() => selectChain);
selectChain.order = vi.fn(() => selectResult());

const deleteChain: Record<string, unknown> = {};
deleteChain.eq = vi.fn((col: string, val: unknown) => {
	eqCalls.push([col, val]);
	return eqCalls.length >= 3 ? deleteChain.selectFn : deleteChain;
});
deleteChain.selectFn = { select: vi.fn(() => deleteResult()) };

const insertFn = vi.fn(() => insertResult());

const mockFrom = vi.fn(() => ({
	select: selectChain.select,
	delete: vi.fn(() => deleteChain),
	insert: insertFn
}));

vi.mock('$lib/server/supabase', () => ({ supabaseAdmin: { from: mockFrom } }));

const { loadAccountNotes, addAccountNote, deleteAccountNote, noteSourceOrgId } =
	await import('./account-notes');

beforeEach(() => {
	vi.clearAllMocks();
	eqCalls.length = 0;
});

describe('loadAccountNotes', () => {
	it('maps joins and flags notes from other orgs', async () => {
		selectResult.mockReturnValue({
			data: [
				{
					id: 'n1',
					body: 'mine',
					created_at: '2026-01-02',
					author_id: 'u1',
					source_org_id: 'org-a',
					profiles: { display_name: 'Ann' },
					organizations: { name: 'Org A' }
				},
				{
					id: 'n2',
					body: 'theirs',
					created_at: '2026-01-01',
					author_id: 'u2',
					source_org_id: 'org-b',
					profiles: [{ display_name: 'Bo' }],
					organizations: [{ name: 'Org B' }]
				}
			],
			error: null
		});
		const notes = await loadAccountNotes('acct-1', ['org-a']);
		expect(notes[0]).toEqual({
			id: 'n1',
			body: 'mine',
			createdAt: '2026-01-02',
			authorId: 'u1',
			authorName: 'Ann',
			sourceOrgId: 'org-a',
			sourceOrgName: 'Org A',
			fromOtherOrg: false
		});
		expect(notes[1]).toMatchObject({
			authorName: 'Bo',
			sourceOrgName: 'Org B',
			fromOtherOrg: true
		});
	});

	it('maps a null author to authorName null', async () => {
		selectResult.mockReturnValue({
			data: [
				{
					id: 'n1',
					body: 'x',
					created_at: 'd',
					author_id: null,
					source_org_id: 'org-a',
					profiles: null,
					organizations: { name: 'Org A' }
				}
			],
			error: null
		});
		const [n] = await loadAccountNotes('acct-1', ['org-a']);
		expect(n.authorId).toBeNull();
		expect(n.authorName).toBeNull();
	});

	it('returns an empty list on error', async () => {
		selectResult.mockReturnValue({ data: null, error: { message: 'boom' } });
		expect(await loadAccountNotes('acct-1', ['org-a'])).toEqual([]);
	});
});

describe('addAccountNote', () => {
	it('inserts without organization_id and reports ok', async () => {
		insertResult.mockReturnValue({ error: null });
		const r = await addAccountNote({
			accountId: 'a',
			authorId: 'u',
			sourceOrgId: 'o',
			body: 'hello'
		});
		expect(r).toEqual({ ok: true });
		expect(insertFn).toHaveBeenCalledWith({
			account_id: 'a',
			author_id: 'u',
			source_org_id: 'o',
			body: 'hello'
		});
	});
	it('reports ok false on error', async () => {
		insertResult.mockReturnValue({ error: { message: 'x' } });
		const r = await addAccountNote({ accountId: 'a', authorId: 'u', sourceOrgId: 'o', body: 'b' });
		expect(r).toEqual({ ok: false });
	});
});

describe('deleteAccountNote', () => {
	it('filters on id, account_id, and author_id', async () => {
		deleteResult.mockReturnValue({ data: [{ id: 'n1' }], error: null });
		const r = await deleteAccountNote('n1', 'a', 'u');
		expect(eqCalls).toEqual([
			['id', 'n1'],
			['account_id', 'a'],
			['author_id', 'u']
		]);
		expect(r).toEqual({ ok: true });
	});
	it('returns ok false when 0 rows match', async () => {
		deleteResult.mockReturnValue({ data: [], error: null });
		expect(await deleteAccountNote('n1', 'a', 'u')).toEqual({ ok: false });
	});
});

describe('noteSourceOrgId', () => {
	it('uses the account org for an own-org account (Nx-BLSR active org differs)', () => {
		const access = { accountId: 'a', accountOrgId: 'org-b', isOwnOrg: true };
		expect(noteSourceOrgId(access, 'org-a')).toBe('org-b');
	});
	it('uses the active org for a federated account', () => {
		const access = { accountId: 'a', accountOrgId: 'org-b', isOwnOrg: false };
		expect(noteSourceOrgId(access, 'org-a')).toBe('org-a');
	});
});
