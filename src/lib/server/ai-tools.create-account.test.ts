import { describe, it, expect } from 'vitest';
import { executeToolCall, shapeAccountNotes } from './ai-tools.js';

type MockRow = Record<string, unknown>;

type SelectCall = {
	filters: Array<{ op: string; col?: string; val?: unknown }>;
	limitN?: number;
	mode?: 'single' | 'maybeSingle' | 'list';
};

type FromState = {
	rows: MockRow[];
	inserted: MockRow[];
	noteInserts: MockRow[];
	noteInsertError: { message: string } | null;
	selectCalls: SelectCall[];
};

function buildQuery(state: FromState, table: string) {
	let current: SelectCall = { filters: [] };

	const chain: Record<string, unknown> = {
		select() {
			current = { filters: [] };
			state.selectCalls.push(current);
			return chain;
		},
		eq(col: string, val: unknown) {
			current.filters.push({ op: 'eq', col, val });
			return chain;
		},
		ilike(col: string, val: unknown) {
			current.filters.push({ op: 'ilike', col, val });
			return chain;
		},
		limit(n: number) {
			current.limitN = n;
			return chain;
		},
		async maybeSingle() {
			current.mode = 'maybeSingle';
			const match = findMatching(state.rows, current.filters);
			return { data: match, error: null };
		},
		async single() {
			current.mode = 'single';
			// For insert().select().single() the most-recent insert is returned
			const last = state.inserted[state.inserted.length - 1] ?? null;
			return { data: last, error: null };
		},
		insert(row: MockRow | MockRow[]) {
			if (table === 'account_notes') {
				const notes = Array.isArray(row) ? row : [row];
				state.noteInserts.push(...notes);
				return Promise.resolve({ data: null, error: state.noteInsertError });
			}
			const toInsert = Array.isArray(row) ? row : [row];
			for (const r of toInsert) {
				state.inserted.push({ id: `acc-${state.inserted.length + 1}`, is_active: true, ...r });
			}
			return chain;
		}
	};
	return chain;
}

function findMatching(rows: MockRow[], filters: SelectCall['filters']) {
	const ilikeMatch = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
	const match = rows.find((row) => {
		return filters.every((f) => {
			if (f.op === 'eq') return row[f.col!] === f.val;
			if (f.op === 'ilike') return ilikeMatch(String(row[f.col!] ?? ''), String(f.val ?? ''));
			return true;
		});
	});
	return match ?? null;
}

function makeCtx(rows: MockRow[], opts: { noteInsertError?: { message: string } } = {}) {
	const state: FromState = {
		rows,
		inserted: [],
		noteInserts: [],
		noteInsertError: opts.noteInsertError ?? null,
		selectCalls: []
	};
	const supabase = {
		from(table: string) {
			return buildQuery(state, table);
		}
	} as unknown as import('@supabase/supabase-js').SupabaseClient;

	return {
		ctx: {
			supabase,
			organizationId: 'org-1',
			userId: 'user-1',
			brandScope: null,
			orgType: 'rep' as const,
			origin: 'http://localhost'
		},
		state
	};
}

describe('create_account dedupe', () => {
	it('returns the existing account with already_exists=true on case-insensitive name match', async () => {
		const { ctx, state } = makeCtx([
			{
				id: 'acc-existing',
				business_name: 'Bloom Boutique',
				city: 'Denver',
				state: 'CO',
				organization_id: 'org-1',
				is_active: true
			}
		]);

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'bloom boutique' },
			ctx
		);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({
			id: 'acc-existing',
			business_name: 'Bloom Boutique',
			city: 'Denver',
			state: 'CO',
			already_exists: true
		});
		expect(state.inserted).toHaveLength(0);
	});

	it('returns a federated match with connected=true when the existing row is in another visible org', async () => {
		// RLS lets the rep see a BOA-owned account via federation; dedupe should
		// catch it and flag it connected instead of inserting a local duplicate.
		const { ctx, state } = makeCtx([
			{
				id: 'acc-federated',
				business_name: 'Bloom Boutique',
				organization_id: 'org-OTHER',
				is_active: true
			}
		]);

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'Bloom Boutique' },
			ctx
		);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({
			id: 'acc-federated',
			business_name: 'Bloom Boutique',
			already_exists: true,
			connected: true
		});
		expect(state.inserted).toHaveLength(0);
	});

	it('ignores inactive matches (own-org or federated) and creates a fresh one', async () => {
		const { ctx, state } = makeCtx([
			{
				id: 'acc-archived',
				business_name: 'Bloom Boutique',
				organization_id: 'org-1',
				is_active: false
			},
			{
				id: 'acc-archived-fed',
				business_name: 'Bloom Boutique',
				organization_id: 'org-OTHER',
				is_active: false
			}
		]);

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'Bloom Boutique' },
			ctx
		);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).already_exists).toBeUndefined();
		expect(state.inserted).toHaveLength(1);
	});

	it('inserts when no match exists', async () => {
		const { ctx, state } = makeCtx([]);

		const result = await executeToolCall(
			'create_account',
			{
				business_name: 'New Shop',
				city: 'Austin',
				state: 'TX'
			},
			ctx
		);

		expect(result.success).toBe(true);
		expect(state.inserted).toHaveLength(1);
		expect(state.inserted[0]).toMatchObject({
			business_name: 'New Shop',
			city: 'Austin',
			state: 'TX',
			organization_id: 'org-1'
		});
	});

	it('rejects empty business_name without hitting the DB', async () => {
		const { ctx, state } = makeCtx([]);
		const result = await executeToolCall('create_account', { business_name: '   ' }, ctx);
		expect(result.success).toBe(false);
		expect(state.selectCalls).toHaveLength(0);
		expect(state.inserted).toHaveLength(0);
	});
});

describe('create_account first note', () => {
	it('does not send notes in the accounts insert and writes the note to account_notes', async () => {
		const { ctx, state } = makeCtx([]);

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'New Shop', notes: '  Prefers early ship windows.  ' },
			ctx
		);

		expect(result.success).toBe(true);
		expect(state.inserted).toHaveLength(1);
		expect(state.inserted[0]).not.toHaveProperty('notes');
		expect(state.noteInserts).toEqual([
			{
				account_id: 'acc-1',
				author_id: 'user-1',
				source_org_id: 'org-1',
				body: 'Prefers early ship windows.'
			}
		]);
		expect((result.data as Record<string, unknown>).note_saved).toBe(true);
	});

	it('skips the note insert when no notes are given', async () => {
		const { ctx, state } = makeCtx([]);

		const result = await executeToolCall('create_account', { business_name: 'New Shop' }, ctx);

		expect(result.success).toBe(true);
		expect(state.noteInserts).toHaveLength(0);
		expect((result.data as Record<string, unknown>).note_saved).toBeUndefined();
	});

	it('skips the note insert when notes are whitespace only', async () => {
		const { ctx, state } = makeCtx([]);

		await executeToolCall('create_account', { business_name: 'New Shop', notes: '   ' }, ctx);

		expect(state.noteInserts).toHaveLength(0);
	});

	it('still succeeds with note_saved=false when the note insert fails', async () => {
		const { ctx, state } = makeCtx([], { noteInsertError: { message: 'rls denied' } });

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'New Shop', notes: 'Pays net 30.' },
			ctx
		);

		expect(result.success).toBe(true);
		expect(state.inserted).toHaveLength(1);
		expect(state.noteInserts).toHaveLength(1);
		expect((result.data as Record<string, unknown>).note_saved).toBe(false);
	});

	it('does not insert a note when the account already exists', async () => {
		const { ctx, state } = makeCtx([
			{
				id: 'acc-existing',
				business_name: 'Bloom Boutique',
				organization_id: 'org-1',
				is_active: true
			}
		]);

		const result = await executeToolCall(
			'create_account',
			{ business_name: 'Bloom Boutique', notes: 'Pays net 30.' },
			ctx
		);

		expect((result.data as Record<string, unknown>).already_exists).toBe(true);
		expect(state.noteInserts).toHaveLength(0);
	});
});

describe('shapeAccountNotes', () => {
	it('replaces the account_notes embed with notes, newest first', () => {
		const row = {
			id: 'acc-1',
			account_notes: [
				{ body: 'old', created_at: '2024-01-01T00:00:00+00:00', id: 'n1' },
				{ body: 'newest', created_at: '2024-03-01T00:00:00+00:00', id: 'n3' },
				{ body: 'middle', created_at: '2024-02-01T00:00:00+00:00', id: 'n2' }
			]
		};

		const shaped = shapeAccountNotes(row);

		expect(shaped).not.toHaveProperty('account_notes');
		expect(shaped.id).toBe('acc-1');
		expect(shaped.notes).toEqual([
			{ body: 'newest', created_at: '2024-03-01T00:00:00+00:00' },
			{ body: 'middle', created_at: '2024-02-01T00:00:00+00:00' },
			{ body: 'old', created_at: '2024-01-01T00:00:00+00:00' }
		]);
	});

	it('caps notes at 5', () => {
		const account_notes = Array.from({ length: 7 }, (_, i) => ({
			body: `note ${i}`,
			created_at: `2024-01-0${i + 1}T00:00:00+00:00`
		}));

		const shaped = shapeAccountNotes({ id: 'acc-1', account_notes });

		expect(shaped.notes).toHaveLength(5);
		expect((shaped.notes as Array<{ body: string }>)[0].body).toBe('note 6');
		expect((shaped.notes as Array<{ body: string }>)[4].body).toBe('note 2');
	});

	it('returns an empty array when the embed is empty or missing', () => {
		expect(shapeAccountNotes({ id: 'a', account_notes: [] }).notes).toEqual([]);
		expect(shapeAccountNotes({ id: 'a', account_notes: null }).notes).toEqual([]);
		expect(shapeAccountNotes({ id: 'a' }).notes).toEqual([]);
	});
});
