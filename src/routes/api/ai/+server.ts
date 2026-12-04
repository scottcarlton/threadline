import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_API_KEY } from '$env/static/private';
import { executeToolCall } from '$lib/server/ai-tools.js';
import { SETUP_PROMPT } from '$lib/server/ai-prompts.js';
import { buildAttachmentBlocks } from '$lib/server/ai-attachments.js';
import { checkAiLimits } from '$lib/server/ai-limits.js';
import { sanitizeConversationHistory } from '$lib/server/ai-history.js';
import {
	appendMessage,
	conversationBelongsTo,
	needsTitle,
	createConversation,
	loadHistory,
	type StoredAttachment
} from '$lib/server/ai-conversations.js';
import { generateTitle } from '$lib/server/ai-conversation-title.js';
import { isSafePath, sanitizeEntityContext } from '$lib/server/ai-context.js';
import { buildStitchTools } from '$lib/server/stitch/tools.js';
import { buildStitchSystem } from '$lib/server/stitch/system.js';
import {
	runStitchTurn,
	toolCallSummary,
	type RunStitchTurnParams,
	type StitchTurnResult
} from '$lib/server/stitch/turn.js';
import { classifyStitchMessage } from '$lib/server/stitch/classify.js';
import { runStitchChatReply } from '$lib/server/stitch/chat.js';
import {
	trackedClient,
	trackedToolExecutor,
	logToolDenial,
	logToolInvalid,
	type TurnContext
} from '$lib/server/stitch/telemetry.js';
import { reportAiDegraded, reportAiError } from '$lib/server/ai-errors.js';
import { randomUUID } from 'node:crypto';
import { aiChatRequestSchema } from '$lib/schemas/ai-chat.js';

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

function describeCurrentPage(path: string): string {
	if (path === '/') return 'Home';
	if (path === '/dashboard') return 'Buyer dashboard';
	if (path === '/brands') return 'Brands list';
	if (path.match(/^\/brands\/[^/]+\/products\/new/)) return 'Creating a new product';
	if (path.match(/^\/brands\/[^/]+\/products\/[^/]+/)) return 'Viewing a product detail page';
	if (path.match(/^\/brands\/[^/]+\/products/)) return 'Product catalog for a brand';
	if (path.match(/^\/brands\/new/)) return 'Creating a new brand';
	if (path.match(/^\/brands\/[^/]+/)) return 'Viewing a brand detail page';
	if (path === '/accounts') return 'Accounts list';
	if (path.match(/^\/accounts\/new/)) return 'Creating a new account';
	if (path.match(/^\/accounts\/[^/]+/)) return 'Viewing an account detail page';
	if (path === '/orders') return 'Orders list';
	if (path.match(/^\/orders\/new/)) return 'Creating a new order';
	if (path.match(/^\/orders\/[^/]+/)) return 'Viewing an order detail page';
	if (path === '/inbox') return 'Email inbox';
	if (path === '/insight' || path === '/reports') return 'Reports and insights';
	if (path === '/appointments') return 'Appointments calendar';
	if (path.match(/^\/settings/)) return 'Settings';
	if (path.match(/^\/organization/)) return 'Organization settings';
	// Unrecognised but well-formed routes are echoed; anything else is the
	// caller putting their own text into the system prompt. See ai-context.ts.
	return isSafePath(path) ? path : 'Unknown page';
}

export const POST: RequestHandler = async ({ request, locals }) => {
	// Buyers — retailer-org members and legacy account_users buyers alike — have a
	// session/user/org but must never reach the org AI endpoint.
	if (!locals.session || !locals.user || !locals.organization || locals.isBuyer) {
		return json({ error: 'Unauthorized' }, { status: 401 });
	}

	const parsed = aiChatRequestSchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return json({ error: 'Invalid payload', details: parsed.error.issues }, { status: 400 });
	}
	const {
		message,
		files,
		conversationHistory,
		conversationId,
		currentPage,
		entityContext: entityCtx,
		agentId,
		stream
	} = parsed.data;
	const origin = request.headers.get('origin') || new URL(request.url).origin;
	const requestStartTime = Date.now();
	const turnId = randomUUID();

	const limit = await checkAiLimits(locals.organization.id, locals.user.id, 'chat');
	if (!limit.allowed) {
		locals.audit.record('assistant.rate_limited', {
			status: 'failure',
			errorMessage: limit.scope,
			metadata: { endpoint: 'chat', scope: limit.scope }
		});
		return json(
			{ error: limit.message },
			{ status: 429, headers: { 'Retry-After': String(limit.retryAfter) } }
		);
	}

	// Resolve the conversation before anything touches the model, so a forged
	// id fails closed rather than silently starting a new thread. The helpers
	// in ai-conversations.ts run through the admin client and therefore bypass
	// RLS, which is why ownership is checked here rather than relied on from
	// the policy.
	let activeConversationId: string | null;
	let isNewConversation = false;
	if (conversationId) {
		const owns = await conversationBelongsTo(conversationId, locals.user.id);
		if (!owns) return json({ error: 'Conversation not found' }, { status: 403 });
		activeConversationId = conversationId;
	} else {
		activeConversationId = await createConversation(locals.user.id, locals.organization.id);
		isNewConversation = activeConversationId !== null;
	}

	// Resolve agent — by explicit agentId or @slug mention
	let agentPrompt: string | null = null;
	let resolvedAgentId: string | null = agentId ?? null;
	let cleanMessage = message;

	const slugMatch = message.match(/^@([\w-]+)\s*/);
	let agentToolWhitelist: string[] | null = null;
	if (slugMatch && !resolvedAgentId) {
		const { data: agentBySlug } = await locals.supabase
			.from('org_agents')
			.select('id, system_prompt, tool_whitelist')
			.eq('organization_id', locals.organization.id)
			.eq('slug', slugMatch[1])
			.eq('is_active', true)
			.single();
		if (agentBySlug) {
			resolvedAgentId = agentBySlug.id;
			agentPrompt = agentBySlug.system_prompt;
			agentToolWhitelist = agentBySlug.tool_whitelist;
			cleanMessage = message.slice(slugMatch[0].length);
		}
	}

	// Built-in setup mode — bypass org_agents lookup
	if (resolvedAgentId === 'setup') {
		agentPrompt = SETUP_PROMPT;
	}

	if (resolvedAgentId && !agentPrompt) {
		const { data: agentById } = await locals.supabase
			.from('org_agents')
			.select('system_prompt, tool_whitelist')
			.eq('id', resolvedAgentId)
			.eq('is_active', true)
			.single();
		if (agentById) {
			agentPrompt = agentById.system_prompt;
			agentToolWhitelist = agentById.tool_whitelist;
		}
	}

	// Build multimodal user content if files are attached. Size, count, and type
	// are validated before anything reaches the prompt.
	const attachments = buildAttachmentBlocks(files);
	if (!attachments.ok) {
		return json({ error: attachments.error }, { status: 400 });
	}

	const userContent: string | Anthropic.ContentBlockParam[] = attachments.blocks.length
		? [...attachments.blocks, { type: 'text', text: cleanMessage }]
		: cleanMessage;

	const role = locals.membership?.role ?? 'guest';

	const pageContext = describeCurrentPage(currentPage ?? '/');

	// Dynamic per-request context
	const entity = sanitizeEntityContext(entityCtx);
	const entityInfo = entity?.summary
		? `\n- Entity in view: ${entity.summary}. The user is currently looking at this ${entity.type} — use this context to answer questions without requiring them to re-specify which ${entity.type} they mean.`
		: '';

	// Check setup state for new rep orgs.
	// All four counts rely on RLS so federation visibility counts: a rep connected
	// to a brand org that already has brands/products/accounts is NOT a new workspace,
	// even if they haven't created their own data yet. Orders are always rep-owned,
	// but we keep the default (RLS also returns own-org orders for reps).
	let setupInfo = '';
	if (locals.orgType === 'rep') {
		const [brandCheck, productCheck, accountCheck, orderCheck] = await Promise.all([
			locals.supabase
				.from('brands')
				.select('id', { count: 'exact', head: true })
				.eq('is_active', true),
			locals.supabase
				.from('products')
				.select('id', { count: 'exact', head: true })
				.eq('is_active', true),
			locals.supabase
				.from('accounts')
				.select('id', { count: 'exact', head: true })
				.eq('is_active', true),
			locals.supabase.from('orders').select('id', { count: 'exact', head: true })
		]);
		const hasBrands = (brandCheck.count ?? 0) > 0;
		const hasProducts = (productCheck.count ?? 0) > 0;
		const hasAccounts = (accountCheck.count ?? 0) > 0;
		const hasOrders = (orderCheck.count ?? 0) > 0;
		if (!hasBrands || !hasProducts || !hasAccounts || !hasOrders) {
			const missing = [];
			if (!hasBrands) missing.push('add a brand (the fashion labels they represent)');
			if (!hasProducts) missing.push('add products to a brand (their product catalog)');
			if (!hasAccounts) missing.push('create an account (retail buyers/stores they sell to)');
			if (!hasOrders) missing.push('create their first order');
			setupInfo = `\nNEW USER SETUP: This is a new workspace still being set up. The user still needs to: ${missing.join(', ')}. If they ask what to do or how to get started, guide them through these steps in order. You can help them create brands, accounts, and orders using your tools.`;
		}
	}

	const systemBlocks = buildStitchSystem({
		organizationName: locals.organization.name,
		orgType: locals.orgType,
		userDisplayName: locals.user.display_name,
		role,
		brandScoped: Boolean(locals.brandScope),
		pageContext,
		entityInfo,
		setupInfo,
		agentPrompt,
		now: new Date()
	});

	const cachedTools = buildStitchTools(agentToolWhitelist);

	try {
		// For an existing conversation, history comes from rows this server
		// wrote, so the forgery vector ai-history.ts guards against does not
		// apply. The sanitizer stays for the first turn of a new conversation
		// and as a fallback when the conversation row could not be created.
		let historyMessages: Anthropic.MessageParam[];
		if (activeConversationId && !isNewConversation) {
			historyMessages = await loadHistory(activeConversationId);
		} else {
			const history = sanitizeConversationHistory(conversationHistory);
			if (history.rejected > 0) {
				console.warn(
					`[ai] discarded ${history.rejected} malformed history turn(s) from user ${locals.user!.id}`
				);
			}
			historyMessages = history.messages;
		}
		const messages: Anthropic.MessageParam[] = [
			...historyMessages,
			{ role: 'user' as const, content: userContent }
		];

		// Persist the user turn before the model call. Attachment bytes are never
		// stored, only enough metadata to render the turn on resume.
		if (activeConversationId) {
			const storedAttachments: StoredAttachment[] | null = files
				? files.map((f) => ({
						name: f.name ?? 'attachment',
						type: f.type,
						size: f.data.length
					}))
				: null;
			await appendMessage(
				activeConversationId,
				'user',
				cleanMessage,
				turnId,
				storedAttachments && storedAttachments.length > 0 ? storedAttachments : null
			);
		}

		// Every row this request writes (usage, tool calls) shares one turn id,
		// so a bad answer can be reassembled from telemetry alone.
		const turn: TurnContext = {
			endpoint: 'chat',
			organizationId: locals.organization!.id,
			userId: locals.user!.id,
			turnId,
			conversationId: activeConversationId
		};

		// Pre-flight: use Haiku to classify whether this needs tools/Sonnet or can be answered directly.
		// Skip classification if files are attached (needs Sonnet vision) or a custom agent is active.
		const needsClassification = typeof userContent === 'string' && !agentPrompt;
		let useHaiku = false;

		if (needsClassification) {
			const { route, recognized } = await classifyStitchMessage({
				client: trackedClient(anthropic, { ...turn, purpose: 'classifier' }),
				history: historyMessages,
				message: userContent as string
			});
			if (!recognized) {
				reportAiDegraded('classifier_unrecognized', degradedContext(turn, 'classifier'));
			}
			useHaiku = route === 'CHAT';
		}

		if (useHaiku) {
			// Simple conversational response — Haiku without tools
			const reply = await runStitchChatReply({
				client: trackedClient(anthropic, { ...turn, purpose: 'chat' }),
				system: systemBlocks,
				messages
			});
			if (reply.malformedSuggestions) {
				reportAiDegraded('suggestions_unparseable', degradedContext(turn, 'chat'));
			}
			const responseText = reply.text;
			const suggestions = reply.suggestions;

			let messageId: string | null = null;
			if (activeConversationId) {
				messageId = await appendMessage(activeConversationId, 'assistant', responseText, turnId);
				if (isNewConversation || (await needsTitle(activeConversationId))) {
					generateTitle({
						anthropic,
						conversationId: activeConversationId,
						firstUserMessage: cleanMessage,
						firstAssistantMessage: responseText,
						organizationId: locals.organization!.id,
						userId: locals.user!.id
					});
				}
			}

			return json({
				response: responseText,
				suggestions,
				conversationId: activeConversationId,
				messageId,
				turnId
			});
		}

		const turnParams = stitchTurnParams({
			systemBlocks,
			cachedTools,
			messages,
			locals,
			role,
			origin,
			turn
		});

		// Streaming branch: return Server-Sent Events so the client can render
		// text deltas and tool progress as they arrive instead of waiting for
		// the full multi-iteration tool loop to finish.
		if (stream === true) {
			return streamResponse({
				turnParams,
				turn,
				locals,
				resolvedAgentId,
				cleanMessage,
				requestStartTime,
				conversationId: activeConversationId,
				isNewConversation
			});
		}

		// Non-streaming callers (attachments, email compose) run the same loop,
		// with the same telemetry, and get the result as one JSON body.
		const result = await runStitchTurn(turnParams);
		reportTurnOutcome(result, turn);
		const responseText = result.text;
		const suggestions = result.suggestions;
		const actions = result.actions;

		// Log agent run if this was an agent invocation
		if (resolvedAgentId) {
			const toolNames = actions.map((a) => a.tool);
			await locals.supabase.from('org_agent_runs').insert({
				agent_id: resolvedAgentId,
				organization_id: locals.organization!.id,
				triggered_by: 'user',
				input_prompt: cleanMessage,
				output_text: responseText,
				tools_used: toolNames.length > 0 ? toolNames : null,
				status: 'completed',
				completed_at: new Date().toISOString(),
				duration_ms: Date.now() - requestStartTime
			});
		}

		// The prompt is the useful part when troubleshooting a Stitch complaint.
		// It passes through the audit redactor, which caps length and masks
		// PII-shaped values, so it is safe to keep.
		locals.audit.record('assistant.queried', {
			subjectId: resolvedAgentId ?? undefined,
			metadata: {
				prompt: cleanMessage,
				tools_used: actions.map((a) => a.tool),
				agent_id: resolvedAgentId ?? null,
				duration_ms: Date.now() - requestStartTime
			}
		});

		let messageId: string | null = null;
		if (activeConversationId) {
			messageId = await appendMessage(
				activeConversationId,
				'assistant',
				responseText,
				turnId,
				null,
				toolCallSummary(result)
			);
			if (isNewConversation || (await needsTitle(activeConversationId))) {
				generateTitle({
					anthropic,
					conversationId: activeConversationId,
					firstUserMessage: cleanMessage,
					firstAssistantMessage: responseText,
					organizationId: locals.organization!.id,
					userId: locals.user!.id
				});
			}
		}

		return json({
			response: responseText,
			actions: actions.length > 0 ? actions : undefined,
			suggestions,
			conversationId: activeConversationId,
			messageId,
			turnId
		});
	} catch (err) {
		reportAiError(err, {
			endpoint: 'chat',
			organizationId: locals.organization?.id ?? null,
			extra: { turnId, conversationId: activeConversationId }
		});
		const errorMessage = err instanceof Error ? err.message : 'An unexpected error occurred';
		locals.audit.record('assistant.queried', {
			status: 'failure',
			errorMessage,
			metadata: { prompt: cleanMessage, duration_ms: Date.now() - requestStartTime }
		});
		// The raw message can carry provider internals (request ids, model
		// names); Sentry and the audit row keep it, the user gets this.
		// The conversation id rides along so a retry continues this thread, which
		// then gets its title, instead of leaving an untitled row in recents.
		return json(
			{ error: STITCH_ERROR_MESSAGE, conversationId: activeConversationId },
			{ status: 500 }
		);
	}
};

/** What the user sees when a turn fails. The details go to Sentry. */
const STITCH_ERROR_MESSAGE = "Stitch couldn't finish that. Try again in a moment.";

function degradedContext(turn: TurnContext, purpose = 'tools') {
	return {
		endpoint: turn.endpoint,
		purpose,
		organizationId: turn.organizationId,
		extra: { turnId: turn.turnId, conversationId: turn.conversationId ?? null }
	};
}

/** Report what a finished turn did wrong without failing: cap hit, bad suggestions. */
function reportTurnOutcome(result: StitchTurnResult, turn: TurnContext): void {
	if (result.hitIterationCap) reportAiDegraded('iteration_cap', degradedContext(turn));
	if (result.malformedSuggestions) {
		reportAiDegraded('suggestions_unparseable', degradedContext(turn));
	}
}

/** Everything both branches pass to runStitchTurn, with telemetry wired in. */
function stitchTurnParams(p: {
	systemBlocks: Anthropic.TextBlockParam[];
	cachedTools: Anthropic.Tool[];
	messages: Anthropic.MessageParam[];
	locals: App.Locals;
	role: string;
	origin: string;
	turn: TurnContext;
}): RunStitchTurnParams {
	return {
		client: trackedClient(anthropic, { ...p.turn, purpose: 'tools' }),
		system: p.systemBlocks,
		tools: p.cachedTools,
		messages: p.messages,
		role: p.role,
		brandScope: p.locals.brandScope ?? null,
		executeTool: trackedToolExecutor(
			(name, input) =>
				executeToolCall(name, input, {
					supabase: p.locals.supabase,
					organizationId: p.locals.organization!.id,
					userId: p.locals.user!.id,
					brandScope: p.locals.brandScope,
					trust: 'interactive',
					orgType: p.locals.orgType === 'brand' ? 'brand' : 'rep',
					origin: p.origin
				}),
			p.turn
		),
		onDenied: (name, reason) => logToolDenial(p.turn, name, reason),
		onInvalid: (name, error) => logToolInvalid(p.turn, name, error)
	};
}

type StreamResponseParams = {
	turnParams: RunStitchTurnParams;
	turn: TurnContext;
	locals: App.Locals;
	resolvedAgentId: string | null;
	cleanMessage: string;
	requestStartTime: number;
	conversationId: string | null;
	isNewConversation: boolean;
};

function streamResponse(params: StreamResponseParams): Response {
	const encoder = new TextEncoder();
	const send = (controller: ReadableStreamDefaultController, payload: unknown) => {
		controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
	};

	const stream = new ReadableStream({
		async start(controller) {
			try {
				const turn = await runStitchTurn({
					...params.turnParams,
					onEvent: (event) => send(controller, event)
				});
				reportTurnOutcome(turn, params.turn);
				const responseText = turn.text;
				const suggestions = turn.suggestions;
				const actions = turn.actions;

				if (params.resolvedAgentId) {
					const toolNames = actions.map((a) => a.tool);
					await params.locals.supabase.from('org_agent_runs').insert({
						agent_id: params.resolvedAgentId,
						organization_id: params.locals.organization!.id,
						triggered_by: 'user',
						input_prompt: params.cleanMessage,
						output_text: responseText,
						tools_used: toolNames.length > 0 ? toolNames : null,
						status: 'completed',
						completed_at: new Date().toISOString(),
						duration_ms: Date.now() - params.requestStartTime
					});
				}

				let messageId: string | null = null;
				if (params.conversationId) {
					messageId = await appendMessage(
						params.conversationId,
						'assistant',
						responseText,
						params.turn.turnId,
						null,
						toolCallSummary(turn)
					);
					if (params.isNewConversation || (await needsTitle(params.conversationId))) {
						generateTitle({
							anthropic,
							conversationId: params.conversationId,
							firstUserMessage: params.cleanMessage,
							firstAssistantMessage: responseText,
							organizationId: params.locals.organization!.id,
							userId: params.locals.user!.id
						});
					}
				}

				send(controller, {
					type: 'done',
					response: responseText,
					actions: actions.length > 0 ? actions : undefined,
					suggestions,
					conversationId: params.conversationId,
					messageId,
					turnId: params.turn.turnId
				});
			} catch (err) {
				reportAiError(err, {
					endpoint: 'chat',
					purpose: 'tools',
					organizationId: params.turn.organizationId,
					extra: { turnId: params.turn.turnId, conversationId: params.conversationId }
				});
				send(controller, { type: 'error', error: STITCH_ERROR_MESSAGE });
			} finally {
				controller.close();
			}
		}
	});

	return new Response(stream, {
		headers: {
			'Content-Type': 'text/event-stream',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive'
		}
	});
}
