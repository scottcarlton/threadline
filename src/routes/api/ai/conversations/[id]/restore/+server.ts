import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { setConversationDeleted } from '$lib/server/ai-conversations.js';

/** Undo for a soft delete from the recents list. */
export const POST: RequestHandler = async ({ locals, params }) => {
	if (!locals.session || !locals.user || !locals.organization || locals.isBuyer) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const restored = await setConversationDeleted(params.id, locals.user.id, false);
	if (!restored) return json({ error: 'Conversation not found' }, { status: 404 });

	return json({ ok: true });
};
