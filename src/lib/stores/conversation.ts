import { writable, get } from 'svelte/store';
import { invalidate, invalidateAll } from '$app/navigation';
import { page } from '$app/stores';
import { entityContext } from './entityContext.js';

export type FileAttachment = {
	name: string;
	type: string;
	data: string; // base64
	size: number;
};

export type Message = {
	// The stored ai_messages row and the request that wrote it. Absent until
	// the server answers, and when the conversation could not be saved.
	id?: string;
	turnId?: string;
	role: 'user' | 'assistant';
	content: string;
	suggestions?: string[];
	attachments?: FileAttachment[];
	// Lightweight per-message progress so the UI can show "Running query_data…"
	// while tools run. Cleared once the response is finalized.
	toolProgress?: string[];
	streaming?: boolean;
};

export type ActiveAgent = {
	id: string;
	name: string;
	slug: string;
} | null;

// Map each tool name to the invalidation keys it affects. Pages declare
// dependencies with `depends('data:key')` in their load fn; for any tool
// whose keys aren't listed we fall back to invalidateAll().
const TOOL_INVALIDATION_KEYS: Record<string, string[]> = {
	create_brand: ['data:brands', 'data:dashboard'],
	update_brand: ['data:brands', 'data:dashboard'],
	create_account: ['data:accounts', 'data:dashboard'],
	update_account: ['data:accounts'],
	create_order: ['data:orders', 'data:dashboard'],
	update_order: ['data:orders'],
	update_order_status: ['data:orders', 'data:dashboard'],
	add_order_lines: ['data:orders'],
	update_order_line: ['data:orders'],
	remove_order_line: ['data:orders'],
	create_season: ['data:seasons'],
	create_show: ['data:shows'],
	create_territory: ['data:territories'],
	update_territory: ['data:territories'],
	assign_account_territory: ['data:accounts', 'data:territories'],
	create_appointment: ['data:appointments'],
	update_appointment: ['data:appointments'],
	delete_appointment: ['data:appointments'],
	archive_entity: ['data:brands', 'data:accounts'],
	add_product: ['data:products'],
	send_email: [],
	draft_email: []
};

// Pure-read tools never mutate state, so we skip invalidation entirely.
const READ_ONLY_TOOLS = new Set([
	'query_data',
	'list_brands',
	'list_accounts',
	'get_dashboard_metrics',
	'get_sales_report',
	'get_style_velocity',
	'get_commission_report',
	'get_account_health',
	'search_emails',
	'list_notion_databases',
	'pull_from_notion'
]);

export type StoredRow = {
	id: string;
	turn_id: string | null;
	role: 'user' | 'assistant';
	content: string;
	attachments: Array<{ name: string; type: string; size: number }> | null;
};

/**
 * Stored rows to store messages.
 *
 * Attachment bytes are never persisted, so `data` comes back empty. It exists
 * only to satisfy FileAttachment; nothing re-sends a resumed attachment to the
 * model.
 */
export function messagesFromStored(rows: StoredRow[]): Message[] {
	return rows.map((row) => {
		const message: Message = { id: row.id, role: row.role, content: row.content };
		if (row.turn_id) message.turnId = row.turn_id;
		if (row.attachments && row.attachments.length > 0) {
			message.attachments = row.attachments.map((a) => ({
				name: a.name,
				type: a.type,
				size: a.size,
				data: ''
			}));
		}
		return message;
	});
}

/** The ids the server returns with an answer, for rating it later. */
export function answerRefs(body: Record<string, unknown>): Pick<Message, 'id' | 'turnId'> {
	const refs: Pick<Message, 'id' | 'turnId'> = {};
	if (typeof body.messageId === 'string') refs.id = body.messageId;
	if (typeof body.turnId === 'string') refs.turnId = body.turnId;
	return refs;
}

export function planInvalidation(actions: Array<{ tool: string }>): {
	keys: string[];
	full: boolean;
} {
	if (actions.length === 0) return { keys: [], full: false };
	const writeActions = actions.filter((a) => !READ_ONLY_TOOLS.has(a.tool));
	if (writeActions.length === 0) return { keys: [], full: false };

	const keys = new Set<string>();
	for (const action of writeActions) {
		const toolKeys = TOOL_INVALIDATION_KEYS[action.tool];
		if (toolKeys === undefined) return { keys: [], full: true };
		for (const key of toolKeys) keys.add(key);
	}
	return { keys: [...keys], full: false };
}

async function invalidateAfterActions(actions: Array<{ tool: string }>) {
	const plan = planInvalidation(actions);
	if (plan.full) {
		await invalidateAll();
		return;
	}
	await Promise.all(plan.keys.map((key) => invalidate(key)));
}

function createConversationStore() {
	const messages = writable<Message[]>([]);
	const loading = writable(false);
	const activeAgent = writable<ActiveAgent>(null);
	const conversationId = writable<string | null>(null);
	const title = writable<string | null>(null);

	/**
	 * Pick up the title the server generates. It runs after the first successful
	 * answer, which is not always the first exchange: a thread whose first turn
	 * failed gets its title on the next one.
	 *
	 * Generation is fire and forget on the server so it never delays the
	 * answer, which means it is usually but not always finished by the time the
	 * response reaches us. One retry covers the common miss; if it is still not
	 * there the header keeps reading "New conversation" and corrects itself the
	 * next time the thread is listed or resumed.
	 */
	async function refreshTitle(id: string, attemptsLeft = 2) {
		try {
			const res = await fetch(`/api/ai/conversations/${id}`);
			if (!res.ok) return;
			const data = await res.json();
			if (data.title) {
				title.set(data.title);
				return;
			}
		} catch {
			return;
		}
		if (attemptsLeft > 1) {
			setTimeout(() => void refreshTitle(id, attemptsLeft - 1), 1500);
		}
	}

	async function sendMessage(text: string, files?: FileAttachment[]) {
		const userMessage: Message = { role: 'user', content: text, attachments: files };
		messages.update((m) => [...m, userMessage]);
		loading.set(true);

		const currentPage = get(page)?.url?.pathname ?? '/';
		const entity = get(entityContext);
		const agent = get(activeAgent);

		try {
			// Once a conversation exists the server reads history from the
			// database and ignores anything sent here, so only the very first
			// message of a new thread needs to carry it.
			const activeId = get(conversationId);
			const wasUntitled = !get(title);
			const history = activeId
				? []
				: get(messages)
						.slice(0, -1)
						.map((m) => ({ role: m.role, content: m.content }));

			// Skip streaming when files are attached — the multimodal path
			// uses Sonnet vision which doesn't compose cleanly with our
			// stream helper's text/tool event model.
			const canStream = !files || files.length === 0;

			const body = JSON.stringify({
				message: text,
				files: files?.map((f) => ({ name: f.name, type: f.type, data: f.data })),
				conversationHistory: history,
				conversationId: activeId,
				currentPage,
				entityContext: entity.summary ? entity : undefined,
				agentId: agent?.id ?? undefined,
				stream: canStream
			});

			const res = await fetch('/api/ai', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body
			});

			const isStream =
				canStream && res.body && res.headers.get('content-type')?.includes('text/event-stream');

			if (!isStream) {
				const data = await res.json();
				if (data.conversationId) conversationId.set(data.conversationId);
				const assistantMessage: Message = {
					...answerRefs(data),
					role: 'assistant',
					// A failed turn answers with { error } and no response; show what
					// the server said rather than a generic line of our own.
					content: data.response ?? data.error ?? "Sorry, I couldn't process that request.",
					suggestions: data.suggestions
				};
				messages.update((m) => [...m, assistantMessage]);
				if (wasUntitled && data.response && data.conversationId)
					void refreshTitle(data.conversationId);
				if (data.actions?.length) await invalidateAfterActions(data.actions);
				return;
			}

			// Append a placeholder assistant message and mutate it as stream deltas arrive.
			messages.update((m) => [
				...m,
				{ role: 'assistant', content: '', streaming: true, toolProgress: [] }
			]);

			const reader = res.body!.getReader();
			const decoder = new TextDecoder();
			let buffer = '';
			let finalActions: Array<{ tool: string }> | undefined;

			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let newlineIndex;
				while ((newlineIndex = buffer.indexOf('\n\n')) !== -1) {
					const chunk = buffer.slice(0, newlineIndex).trim();
					buffer = buffer.slice(newlineIndex + 2);
					if (!chunk.startsWith('data:')) continue;
					const payload = chunk.slice(5).trim();
					if (!payload) continue;
					let event: Record<string, unknown>;
					try {
						event = JSON.parse(payload);
					} catch {
						continue;
					}
					applyStreamEvent(event, messages);
					if (event.type === 'done') {
						finalActions = event.actions as Array<{ tool: string }> | undefined;
						if (typeof event.conversationId === 'string') {
							conversationId.set(event.conversationId);
						}
					}
				}
			}

			// Clear the streaming flag on the last assistant message.
			messages.update((m) => {
				const last = m[m.length - 1];
				if (last && last.role === 'assistant') last.streaming = false;
				return [...m];
			});

			const newId = get(conversationId);
			if (wasUntitled && newId) void refreshTitle(newId);

			if (finalActions?.length) await invalidateAfterActions(finalActions);
		} catch {
			messages.update((m) => [
				...m,
				{ role: 'assistant', content: 'Something went wrong. Please try again.' }
			]);
		} finally {
			loading.set(false);
		}
	}

	async function loadConversation(id: string, activeOrgId?: string) {
		loading.set(true);
		try {
			const res = await fetch(`/api/ai/conversations/${id}`);
			if (!res.ok) return;
			const data = await res.json();

			// Align the active org with the thread before its history reaches a
			// model holding org-scoped tools. Only a user with memberships in more
			// than one org can ever reach this branch.
			if (activeOrgId && data.organizationId && data.organizationId !== activeOrgId) {
				const switched = await fetch('/api/org/switch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ orgId: data.organizationId })
				});
				if (!switched.ok) return;
				await invalidateAll();
			}

			messages.set(messagesFromStored(data.messages ?? []));
			conversationId.set(data.id);
			title.set(data.title ?? null);
		} finally {
			loading.set(false);
		}
	}

	/**
	 * Ends the session in the UI only. The thread is already persisted, so this
	 * is no longer destructive: it leaves the current conversation rather than
	 * discarding it.
	 */
	function clear() {
		messages.set([]);
		conversationId.set(null);
		title.set(null);
		activeAgent.set(null);
	}

	function setAgent(agent: ActiveAgent) {
		activeAgent.set(agent);
	}

	return {
		messages,
		loading,
		activeAgent,
		conversationId,
		title,
		sendMessage,
		loadConversation,
		clear,
		setAgent
	};
}

function applyStreamEvent(
	event: Record<string, unknown>,
	messages: ReturnType<typeof writable<Message[]>>
) {
	const type = event.type as string;
	messages.update((m) => {
		const last = m[m.length - 1];
		if (!last || last.role !== 'assistant') return m;
		if (type === 'text' && typeof event.delta === 'string') {
			last.content += event.delta;
		} else if (type === 'tool_start' && typeof event.name === 'string') {
			last.toolProgress = [...(last.toolProgress ?? []), `Running ${event.name}…`];
		} else if (type === 'tool_result' && typeof event.name === 'string') {
			const ok = event.ok !== false;
			last.toolProgress = [
				...(last.toolProgress ?? []),
				ok ? `✓ ${event.name}` : `✗ ${event.name}`
			];
		} else if (type === 'done') {
			if (typeof event.response === 'string' && event.response.length > 0) {
				last.content = event.response;
			}
			if (Array.isArray(event.suggestions)) {
				last.suggestions = event.suggestions as string[];
			}
			Object.assign(last, answerRefs(event));
			last.toolProgress = undefined;
		} else if (type === 'error') {
			last.content = (event.error as string) || 'Something went wrong.';
		}
		return [...m];
	});
}

export const conversation = createConversationStore();
