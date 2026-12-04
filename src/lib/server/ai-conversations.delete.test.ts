import { describe, it, expect, vi, beforeEach } from 'vitest';

// A fake admin client over one in-memory table. Reads and updates only touch
// rows that match every .eq() and .is() filter the code applied, so a query
// that forgets the owner or deleted_at filter reaches rows it should not and
// the tests catch it.
type Row = Record<string, unknown>;
let conversations: Row[];

function from(table: string) {
	if (table !== 'ai_conversations') throw new Error(`unexpected table ${table}`);
	const filters: Row = {};
	let patch: Row | null = null;
	const matches = () =>
		conversations.filter((r) => Object.entries(filters).every(([k, v]) => (r[k] ?? null) === v));
	const builder = {
		update: (values: Row) => {
			patch = values;
			return builder;
		},
		select: () => {
			// An update ends with .select('id'); a read keeps chaining filters.
			if (patch) {
				const hit = matches();
				for (const r of hit) Object.assign(r, patch);
				return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null });
			}
			return builder;
		},
		eq: (column: string, value: unknown) => {
			filters[column] = value;
			return builder;
		},
		is: (column: string, value: unknown) => {
			filters[column] = value;
			return builder;
		},
		maybeSingle: async () => ({ data: matches()[0] ?? null, error: null })
	};
	return builder;
}

vi.mock('./supabase.js', () => ({ supabaseAdmin: { from } }));

const { setConversationDeleted, conversationBelongsTo } = await import('./ai-conversations.js');

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CONVO = '33333333-3333-4333-8333-333333333333';

beforeEach(() => {
	conversations = [{ id: CONVO, profile_id: OWNER, deleted_at: null }];
});

describe('setConversationDeleted', () => {
	it('lets the owner delete, and the conversation stops resolving for them', async () => {
		expect(await setConversationDeleted(CONVO, OWNER, true)).toBe(true);
		expect(conversations[0].deleted_at).not.toBeNull();
		expect(await conversationBelongsTo(CONVO, OWNER)).toBe(false);
	});

	it('refuses someone else and leaves the row untouched', async () => {
		expect(await setConversationDeleted(CONVO, OTHER, true)).toBe(false);
		expect(conversations[0].deleted_at).toBeNull();
	});

	it('restores a deleted conversation for its owner', async () => {
		await setConversationDeleted(CONVO, OWNER, true);
		expect(await setConversationDeleted(CONVO, OWNER, false)).toBe(true);
		expect(conversations[0].deleted_at).toBeNull();
		expect(await conversationBelongsTo(CONVO, OWNER)).toBe(true);
	});

	it('does not let someone else restore a deleted conversation', async () => {
		await setConversationDeleted(CONVO, OWNER, true);
		expect(await setConversationDeleted(CONVO, OTHER, false)).toBe(false);
		expect(conversations[0].deleted_at).not.toBeNull();
	});
});
