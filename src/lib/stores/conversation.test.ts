import { describe, it, expect, vi } from 'vitest';

// Stub $app modules before importing the store so the module can load in a
// test environment — the store imports invalidate/invalidateAll/page eagerly.
vi.mock('$app/navigation', () => ({
	invalidate: vi.fn(),
	invalidateAll: vi.fn()
}));
vi.mock('$app/stores', () => ({
	page: { subscribe: () => () => {} }
}));

const { answerRefs, conversation, messagesFromStored, planInvalidation } =
	await import('./conversation.js');
const { get } = await import('svelte/store');

// windowHistory used to live here. It trimmed to the last 10 messages and
// replaced the rest with a topic summary plus a fabricated "Understood, I have
// that context." assistant turn. The server now trims real rows out of
// ai_messages, so both the function and its tests are gone.
describe('messagesFromStored', () => {
	it('maps stored rows into store messages, keeping the row and turn ids', () => {
		expect(
			messagesFromStored([
				{ id: 'm1', turn_id: 't1', role: 'user', content: 'hi', attachments: null },
				{ id: 'm2', turn_id: 't1', role: 'assistant', content: 'hello', attachments: null }
			])
		).toEqual([
			{ id: 'm1', turnId: 't1', role: 'user', content: 'hi' },
			{ id: 'm2', turnId: 't1', role: 'assistant', content: 'hello' }
		]);
	});

	it('leaves turnId off rows saved before turns were recorded', () => {
		const [message] = messagesFromStored([
			{ id: 'm1', turn_id: null, role: 'assistant', content: 'hello', attachments: null }
		]);
		expect(message).toEqual({ id: 'm1', role: 'assistant', content: 'hello' });
	});

	it('carries attachment metadata through without file data', () => {
		const result = messagesFromStored([
			{
				id: 'm1',
				turn_id: null,
				role: 'user',
				content: 'see attached',
				attachments: [{ name: 'po.pdf', type: 'application/pdf', size: 1024 }]
			}
		]);
		expect(result[0].attachments).toEqual([
			{ name: 'po.pdf', type: 'application/pdf', size: 1024, data: '' }
		]);
	});

	it('returns an empty array for no rows', () => {
		expect(messagesFromStored([])).toEqual([]);
	});
});

describe('answerRefs', () => {
	it('reads the saved message id and turn id off an answer', () => {
		expect(answerRefs({ response: 'hi', messageId: 'm1', turnId: 't1' })).toEqual({
			id: 'm1',
			turnId: 't1'
		});
	});

	it('leaves out ids the server could not give', () => {
		expect(answerRefs({ response: 'hi', messageId: null, turnId: 't1' })).toEqual({
			turnId: 't1'
		});
		expect(answerRefs({ type: 'done' })).toEqual({});
	});
});

describe('planInvalidation', () => {
	it('returns no keys for an empty action list', () => {
		expect(planInvalidation([])).toEqual({ keys: [], full: false });
	});

	it('skips invalidation when only read-only tools were called', () => {
		const plan = planInvalidation([{ tool: 'query_data' }, { tool: 'list_brands' }]);
		expect(plan).toEqual({ keys: [], full: false });
	});

	it('collects keys for known write tools without duplicates', () => {
		const plan = planInvalidation([
			{ tool: 'create_order' },
			{ tool: 'update_order_status' },
			{ tool: 'query_data' }
		]);
		expect(plan.full).toBe(false);
		expect(plan.keys.sort()).toEqual(['data:dashboard', 'data:orders']);
	});

	it('falls back to full invalidation for unknown tools', () => {
		const plan = planInvalidation([{ tool: 'a_new_write_tool_not_in_the_map' }]);
		expect(plan).toEqual({ keys: [], full: true });
	});
});

describe('sendMessage after a failed first turn', () => {
	function jsonResponse(body: unknown, status = 200) {
		return new Response(JSON.stringify(body), {
			status,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	it('shows the server error, keeps the thread, and fetches the title on the retry', async () => {
		conversation.clear();
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		fetchMock.mockResolvedValueOnce(
			jsonResponse({ error: 'Stitch could not finish that.', conversationId: 'conv-1' }, 500)
		);
		await conversation.sendMessage('Who is the buyer');

		const afterFailure = get(conversation.messages);
		expect(afterFailure.at(-1)).toMatchObject({
			role: 'assistant',
			content: 'Stitch could not finish that.'
		});
		expect(get(conversation.conversationId)).toBe('conv-1');
		// No answer means no title yet, so there is nothing to fetch.
		expect(fetchMock).toHaveBeenCalledTimes(1);

		fetchMock.mockResolvedValueOnce(
			jsonResponse({ response: 'Jane Smith.', conversationId: 'conv-1' })
		);
		fetchMock.mockResolvedValueOnce(jsonResponse({ title: 'Bloom Boutique Buyer' }));
		await conversation.sendMessage('Who is the buyer');

		const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
		expect(retryBody.conversationId).toBe('conv-1');
		await vi.waitFor(() => expect(get(conversation.title)).toBe('Bloom Boutique Buyer'));
		expect(fetchMock.mock.calls[2][0]).toBe('/api/ai/conversations/conv-1');

		vi.unstubAllGlobals();
	});
});
