<script lang="ts">
	import '../app.css';
	import { Toaster, toast } from 'svelte-sonner';
	import { browser } from '$app/environment';
	import { page } from '$app/stores';
	import { navigating } from '$app/stores';
	import { goto, beforeNavigate, afterNavigate, onNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { get } from 'svelte/store';
	import Sidebar from '$lib/components/layout/sidebar.svelte';
	import Navbar from '$lib/components/layout/navbar.svelte';
	import SearchDialog from '$lib/components/layout/SearchDialog.svelte';
	import NotificationToasts from '$lib/components/notifications/NotificationToasts.svelte';
	import NotificationCenter from '$lib/components/notifications/NotificationCenter.svelte';
	import Markdown from '$lib/components/ai/Markdown.svelte';
	import DictationWaveform from '$lib/components/ai/DictationWaveform.svelte';
	import SuggestionPanel from '$lib/components/ai/SuggestionPanel.svelte';
	import ConversationList, {
		type ConversationSummary
	} from '$lib/components/ai/ConversationList.svelte';
	import {
		Tooltip,
		TooltipContent,
		TooltipProvider,
		TooltipTrigger
	} from '$lib/components/ui/tooltip/index.js';
	import { suggestPrompts, type SuggestionMatch } from '$lib/utils/ai-suggest.js';
	import { entityContext } from '$lib/stores/entityContext.js';
	import { startUnreadPolling } from '$lib/stores/unread.js';
	import { startNotificationPolling } from '$lib/stores/notifications.js';
	import { startAppointmentPolling } from '$lib/stores/appointments.js';
	import { startOrderAttentionPolling } from '$lib/stores/orderAttention.js';
	import {
		registerServiceWorker,
		requestOfflinePages,
		warmProductImages,
		isOnline,
		isStandalone
	} from '$lib/stores/pwa.js';
	import { orderSnapshot, outbox, requestPersistentStorage } from '$lib/offline';
	import { warmImageUrls } from '$lib/pwa/offline-shell';
	import { confirmSignOut } from '$lib/offline/sync-ui';
	import { registerSenders } from '$lib/offline/senders';
	import SyncPanel from '$lib/components/pwa/SyncPanel.svelte';
	import SignOutWarning from '$lib/components/pwa/SignOutWarning.svelte';
	import OfflineBanner from '$lib/components/pwa/OfflineBanner.svelte';
	import InstallPrompt from '$lib/components/pwa/InstallPrompt.svelte';
	import { startVoiceCapture, type VoiceCaptureHandle } from '$lib/utils/voice-capture';
	import { conversation } from '$lib/stores/conversation.js';
	import type { FileAttachment } from '$lib/stores/conversation.js';
	import { setupWizard } from '$lib/stores/setup-wizard.js';
	import SetupQuestionCard from '$lib/components/setup/SetupQuestionCard.svelte';

	const setupWizardState = setupWizard;
	import { preferences } from '$lib/stores/preferences.js';
	import { isLgUp } from '$lib/utils/viewport.js';
	import { cart } from '$lib/stores/cart.js';
	import MobileBottomNav from '$lib/components/layout/MobileBottomNav.svelte';
	import { selectedProductIds } from '$lib/stores/productSelection.js';
	import { supabase } from '$lib/supabase.js';
	import { clearAppCaches } from '$lib/utils/clear-app-caches.js';

	const { messages, loading, title: conversationTitle } = conversation;

	function getUserInitials(name?: string | null): string {
		if (!name) return '??';
		return name
			.split(' ')
			.map((w) => w[0])
			.join('')
			.toUpperCase()
			.slice(0, 2);
	}

	async function handleSignOut() {
		// Sign-out deletes the offline outbox; confirm first if it holds unsent work.
		if (!(await confirmSignOut(outbox.unsynced))) return;
		// First, so a failed network call below can't leave cached data behind.
		await clearAppCaches();
		await supabase.auth.signOut();
		// Clear the httpOnly active_org_id cookie server-side; client signOut can't.
		await fetch('/logout', { method: 'POST' });
		goto(resolve('/login'));
	}

	let { children, data } = $props();

	$effect(() => {
		if (data.isBuyer) cart.hydrate(data.cartItems ?? []);
	});

	// Apply appearance preference
	$effect(() => {
		const pref = $preferences.appearance;
		const html = document.documentElement;

		if (pref === 'dark') {
			html.classList.add('dark');
		} else if (pref === 'light') {
			html.classList.remove('dark');
		} else {
			// auto: follow system
			const mq = window.matchMedia('(prefers-color-scheme: dark)');
			const apply = () => html.classList.toggle('dark', mq.matches);
			apply();
			mq.addEventListener('change', apply);
			return () => mq.removeEventListener('change', apply);
		}
	});

	// Apply animations preference
	$effect(() => {
		const pref = $preferences.animations;
		const html = document.documentElement;

		if (pref === 'disabled') {
			html.classList.add('reduce-motion');
		} else if (pref === 'enabled') {
			html.classList.remove('reduce-motion');
		} else {
			// auto: follow system
			const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
			const apply = () => html.classList.toggle('reduce-motion', mq.matches);
			apply();
			mq.addEventListener('change', apply);
			return () => mq.removeEventListener('change', apply);
		}
	});

	// New SW versions take over silently via clients.claim(); users pick up
	// fresh code on the next navigation. A "Reload" toast on every deploy is
	// noise on a continuously-deployed environment.

	let mainEl = $state<HTMLElement | null>(null);
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive scroll cache, not rendered
	const scrollPositions = new Map<string, number>();

	beforeNavigate(({ from }) => {
		if (mainEl && from?.url.pathname) {
			scrollPositions.set(from.url.pathname, mainEl.scrollTop);
		}
	});

	afterNavigate(({ from, to, type }) => {
		if (!mainEl) return;
		if (from?.url.pathname === to?.url.pathname) return;

		if (type === 'popstate' && to?.url.pathname) {
			const saved = scrollPositions.get(to.url.pathname);
			if (saved != null) {
				requestAnimationFrame(() => {
					mainEl!.scrollTop = saved;
				});
				return;
			}
		}

		mainEl.scrollTop = 0;

		const leftProducts =
			from?.url.pathname.startsWith('/products') && !to?.url.pathname.startsWith('/products');
		if (leftProducts && $selectedProductIds.length > 0) {
			selectedProductIds.set([]);
		}
	});

	onNavigate((nav) => {
		if (typeof document === 'undefined') return;
		const startViewTransition = (
			document as Document & {
				startViewTransition?: (cb: () => Promise<void>) => unknown;
			}
		).startViewTransition;
		if (!startViewTransition) return;
		if (nav.from?.url.pathname === nav.to?.url.pathname) return;
		return new Promise((resolve) => {
			startViewTransition.call(document, async () => {
				resolve();
				await nav.complete;
			});
		});
	});

	onMount(() => {
		if (data.session) {
			const stopUnread = startUnreadPolling(60000);
			const stopAppointments = startAppointmentPolling(60000);
			const stopAttention = startOrderAttentionPolling(60000);
			const stopNotifications = startNotificationPolling(30000);
			registerServiceWorker();
			// Offline outbox (SCO-206): send anything this rep saved while offline.
			if (data.user?.id) {
				void outbox.start(data.user.id).then(() => registerSenders(outbox));
				// Reps keep the order wizard's data on the device (SCO-208).
				if (!data.isBuyer && data.organization?.id) {
					void orderSnapshot.start(data.user.id, data.organization.id);
				}
				if ($isStandalone) void requestPersistentStorage();
			}
			// Offline app shell (SCO-209): keep the offline pages cached for this
			// user, and refresh them when a new worker takes over or the
			// connection returns.
			const refreshOfflinePages = () => void requestOfflinePages({ buyer: !!data.isBuyer });
			navigator.serviceWorker?.addEventListener('controllerchange', refreshOfflinePages);
			window.addEventListener('online', refreshOfflinePages);
			return () => {
				navigator.serviceWorker?.removeEventListener('controllerchange', refreshOfflinePages);
				window.removeEventListener('online', refreshOfflinePages);
				outbox.stop();
				orderSnapshot.stop();
				stopUnread?.();
				stopAppointments?.();
				stopAttention?.();
				stopNotifications?.();
			};
		}
	});

	// Fetch product images ahead whenever a fresh catalog lands, so the order
	// wizard has pictures offline (SCO-208).
	const currentSnapshot = orderSnapshot.current;
	let warmedAt = 0;
	$effect(() => {
		const snap = $currentSnapshot;
		if (!snap || snap.fetchedAt === warmedAt) return;
		warmedAt = snap.fetchedAt;
		void warmProductImages(warmImageUrls(snap.products));
	});

	// The cached offline pages carry the current org's data, so re-cache on
	// sign-in and on every org switch.
	$effect(() => {
		const orgId = data.organization?.id;
		if (data.session && (orgId || data.isBuyer))
			void requestOfflinePages({ buyer: !!data.isBuyer });
	});

	const chatFontStyle = $derived(
		$preferences.chatFont === 'sans'
			? 'font-family: Georgia, "Times New Roman", serif; font-size: 16px'
			: $preferences.chatFont === 'system'
				? 'font-family: system-ui, sans-serif; font-size: 16px'
				: 'font-family: var(--font-sans); font-size: 16px'
	);

	const isAuthRoute = $derived(
		$page.url.pathname === '/' ||
			$page.url.pathname.startsWith('/login') ||
			$page.url.pathname.startsWith('/invite') ||
			$page.url.pathname.startsWith('/buyer-invite') ||
			$page.url.pathname.startsWith('/connect') ||
			$page.url.pathname.startsWith('/upload') ||
			$page.url.pathname.startsWith('/onboarding') ||
			$page.url.pathname.startsWith('/beta') ||
			$page.url.pathname.startsWith('/legal') ||
			$page.url.pathname.startsWith('/reports/shared/')
	);

	const hideAiDock = $derived(
		data.isBuyer ||
			$preferences.autoHideDock ||
			$page.url.pathname.endsWith('/new') ||
			$page.url.pathname === '/inbox'
	);

	let dockPeeking = $state(false);
	let dockFocused = $state(false);
	let peekTimeout: ReturnType<typeof setTimeout> | undefined;

	function handleMouseMove(e: MouseEvent) {
		if (!hideAiDock || data.isBuyer) return;
		const distFromBottom = window.innerHeight - e.clientY;
		if (distFromBottom < 15) {
			if (!dockPeeking) {
				clearTimeout(peekTimeout);
				dockPeeking = true;
			}
		} else if (distFromBottom > 60 && dockPeeking && !dockFocused) {
			clearTimeout(peekTimeout);
			peekTimeout = setTimeout(() => {
				if (!dockFocused) dockPeeking = false;
			}, 150);
		}
	}

	function handleDockFocusIn() {
		dockFocused = true;
		clearTimeout(peekTimeout);
	}

	function handleDockFocusOut() {
		dockFocused = false;
		// Hide after losing focus if cursor is far from bottom
		peekTimeout = setTimeout(() => {
			if (!dockFocused) dockPeeking = false;
		}, 300);
	}

	let notificationsOpen = $state(false);

	// Mobile-first: default closed everywhere, including SSR. On the desktop
	// client, the matchMedia check + saved preference open it back up. This
	// avoids an SSR=open / mobile-client=closed mismatch that flashes the
	// sidebar in-then-out on every initial render and route transition.
	let sidebarOpen = $state<boolean>(
		browser && matchMedia('(min-width: 1024px)').matches
			? ($preferences.sidebarOpen ?? true)
			: false
	);

	$effect(() => {
		preferences.setSidebarOpen(sidebarOpen);
	});
	let sidebarMounted = $state(false);
	onMount(() => {
		requestAnimationFrame(() => {
			sidebarMounted = true;
		});
		// Buyers never reach the org assistant, and the endpoint 401s for them.
		if (data.organization && !data.isBuyer) void loadRecentConversations();
	});

	let showHelp = $state(false);
	let aiPanelOpen = $state(false);
	let chatPanelCollapsed = $state(false);
	let mobileAiDockOpen = $state(false);
	let messagesContainer = $state<HTMLDivElement | null>(null);
	let aiInputEl = $state<HTMLDivElement | null>(null);

	let hasAiInput = $state(false);
	// Typeahead under the dock input. Best match first; the panel renders it
	// bottom-up so the best sits nearest the cursor. -1 means nothing is
	// highlighted, which keeps Enter sending whatever the user actually typed.
	let aiSuggestions = $state<SuggestionMatch[]>([]);
	let suggestionIndex = $state(-1);
	let fileInput = $state<HTMLInputElement | null>(null);
	const availableAgents = $derived(data.agents ?? []);
	let showAgentPicker = $state(false);
	let showConversationList = $state(false);
	let recentConversations = $state<ConversationSummary[]>([]);

	// Loaded up front rather than on open, because the list button is disabled
	// when the user has no past conversations and that has to be known before
	// the first click.
	async function loadRecentConversations() {
		try {
			const res = await fetch('/api/ai/conversations');
			if (!res.ok) return;
			const data = await res.json();
			recentConversations = data.conversations ?? [];
		} catch {
			// A failed load leaves the button disabled, which is the safe default.
		}
	}

	// The row leaves the list at once; a failed request puts it back. Deletion
	// is soft, so Undo restores the row on the server and reloads the list.
	async function deleteConversation(id: string) {
		const previous = recentConversations;
		recentConversations = recentConversations.filter((c) => c.id !== id);
		if (recentConversations.length === 0) showConversationList = false;

		const res = await fetch(`/api/ai/conversations/${id}`, { method: 'DELETE' }).catch(() => null);
		if (!res?.ok) {
			recentConversations = previous;
			toast.error("Couldn't delete that conversation. Try again.");
			return;
		}

		// The open thread is gone from the server, so the panel starts fresh.
		if (get(conversation.conversationId) === id) conversation.clear();

		toast('Conversation deleted', {
			action: { label: 'Undo', onClick: () => void restoreConversation(id) }
		});
	}

	async function restoreConversation(id: string) {
		const res = await fetch(`/api/ai/conversations/${id}/restore`, { method: 'POST' }).catch(
			() => null
		);
		if (!res?.ok) {
			toast.error("Couldn't restore that conversation.");
			return;
		}
		await loadRecentConversations();
	}

	const { activeAgent } = conversation;
	let attachedFiles = $state<{ file: File; preview?: string }[]>([]);
	let voiceMode = $state(false);
	let voiceState = $state<'idle' | 'listening' | 'processing' | 'speaking'>('idle');
	let currentAudio = $state<HTMLAudioElement | null>(null);
	// Persistent <audio> element pre-unlocked by an initial user gesture
	// (the voice-mode toggle tap). Required on iOS Safari so subsequent
	// playVoiceResponse() calls can play() after an awaited fetch.
	let unlockedAudio: HTMLAudioElement | null = null;
	const UNLOCK_AUDIO_SRC =
		'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQwAAAAAAAAAAAAAAAAAAAAAAASW5mbwAAAA8AAAABAAABDgD///////////////////////////////////////////////////////////////////////////////////////////////8AAAAATGF2YzU4LjEzAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/+xDEAAPAAAGkAAAAIAAANIAAAARMQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EMQpg8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xDEUgPAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sQxHsDwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EMSkA8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sQxM2DwAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7EMT2A8AAAaQAAAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV';
	const hasAttachments = $derived(attachedFiles.length > 0);

	function getAiInput(): string {
		return aiInputEl?.innerText?.trim() ?? '';
	}

	function clearAiInput() {
		// eslint-disable-next-line svelte/no-dom-manipulating -- contenteditable element managed outside Svelte's reactive graph
		if (aiInputEl) aiInputEl.innerHTML = '';
		hasAiInput = false;
		closeSuggestions();
	}

	function closeSuggestions() {
		aiSuggestions = [];
		suggestionIndex = -1;
	}

	function refreshSuggestions() {
		if (data.isBuyer) {
			closeSuggestions();
			return;
		}
		aiSuggestions = suggestPrompts({
			query: getAiInput(),
			path: $page.url.pathname,
			orgType: data.orgType,
			role: data.membership?.role ?? 'guest',
			brandScope: data.brandScope ?? null,
			entityType: $entityContext.type
		});
		suggestionIndex = -1;
	}

	/** Replace the input with a suggestion, leaving the cursor at the end. */
	function applySuggestion(text: string) {
		if (!aiInputEl) return;
		// eslint-disable-next-line svelte/no-dom-manipulating -- contenteditable element managed outside Svelte's reactive graph
		aiInputEl.innerText = text;
		hasAiInput = true;
		closeSuggestions();
		focusAiInput();
	}

	function sendSuggestion(text: string) {
		clearAiInput();
		sendAiMessage(text);
	}

	/**
	 * Move the highlight. The panel renders bottom-up, so a higher index is
	 * further up the screen: ArrowUp increments.
	 */
	function moveSuggestion(delta: number) {
		const next = suggestionIndex + delta;
		if (next < -1) return;
		suggestionIndex = Math.min(next, aiSuggestions.length - 1);
	}

	function handleAiInput() {
		hasAiInput = !!getAiInput();
		refreshSuggestions();
	}

	function focusAiInput() {
		if (aiInputEl) {
			aiInputEl.focus();
			// Move cursor to end
			const sel = window.getSelection();
			if (sel && aiInputEl.childNodes.length > 0) {
				sel.selectAllChildren(aiInputEl);
				sel.collapseToEnd();
			}
		}
	}

	function scrollToBottom() {
		if (messagesContainer) {
			requestAnimationFrame(() => {
				messagesContainer!.scrollTop = messagesContainer!.scrollHeight;
			});
		}
	}

	// Auto-open panel and scroll on new messages
	let prevMessageCount = 0;
	$effect(() => {
		const count = $messages.length;
		if (count > prevMessageCount) {
			aiPanelOpen = true;
			scrollToBottom();
		}
		prevMessageCount = count;
	});

	$effect(() => {
		if ($page.url.pathname && !$isLgUp) {
			sidebarOpen = false;
		}
	});

	// Org display name
	const isBrandScoped = $derived(
		data.brandScope !== null &&
			(data.brandScope?.length ?? 0) > 0 &&
			(data.membership?.role === 'member' ||
				data.membership?.role === 'sales' ||
				data.membership?.role === 'guest')
	);

	// Nx-BLSR: user is a sales-role member in 2+ brand orgs. Acts as one unified
	// portal across those brand orgs — no per-org switcher, no per-brand dropdown.
	const isNxBlsr = $derived(
		(data.allMemberships?.filter((m) => m.organizations?.org_type === 'brand' && m.role === 'sales')
			.length ?? 0) > 1
	);

	const buyerAccountName = $derived(data.buyerAccounts?.[0]?.accounts?.business_name ?? null);

	const orgDisplayName = $derived(
		data.isSystemAdmin
			? 'Threadline'
			: data.isBuyer && buyerAccountName
				? buyerAccountName
				: isNxBlsr
					? 'Threadline'
					: isBrandScoped && data.scopedBrandNames?.length
						? data.scopedBrandNames.join(', ')
						: (data.organization?.name ?? 'Threadline')
	);

	function handleAiKeydown(e: KeyboardEvent) {
		if (aiSuggestions.length > 0) {
			if (e.key === 'ArrowUp') {
				e.preventDefault();
				moveSuggestion(1);
				return;
			}
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				moveSuggestion(-1);
				return;
			}
			if (e.key === 'Escape') {
				e.preventDefault();
				// The window handler closes the conversation panel on Escape. While
				// the typeahead is open it owns the key.
				e.stopPropagation();
				closeSuggestions();
				return;
			}
			if (suggestionIndex >= 0) {
				if (e.key === 'Tab') {
					e.preventDefault();
					applySuggestion(aiSuggestions[suggestionIndex].text);
					return;
				}
				if (e.key === 'Enter' && !e.shiftKey) {
					e.preventDefault();
					sendSuggestion(aiSuggestions[suggestionIndex].text);
					return;
				}
			}
		}

		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			sendAiMessage();
		}
		// Shift+Enter is default behavior (line break in contenteditable)
	}

	let lastNonShortcutKey = 0;
	let lastKeyWasSlash = 0;
	const KEY_CHORD_WINDOW = 500;

	function isEditableTarget(): boolean {
		const el = document.activeElement;
		if (!el) return false;
		if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
		if ((el as HTMLElement).isContentEditable) return true;
		return false;
	}

	function handleGlobalKeydown(e: KeyboardEvent) {
		// Escape closes overlays regardless of focus
		if (e.key === 'Escape') {
			if (aiPanelOpen) {
				aiPanelOpen = false;
				return;
			}
			if (showHelp) {
				showHelp = false;
				return;
			}
		}

		if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
			e.preventDefault();
			focusAiInput();
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === '/') {
			e.preventDefault();
			sidebarOpen = !sidebarOpen;
			return;
		}

		// Skip all other shortcuts when inside editable fields
		if (isEditableTarget()) return;

		// "/" + "k" chord → focus AI input
		if (
			e.key === 'k' &&
			!e.metaKey &&
			!e.ctrlKey &&
			Date.now() - lastKeyWasSlash < KEY_CHORD_WINDOW
		) {
			e.preventDefault();
			lastKeyWasSlash = 0;
			focusAiInput();
			return;
		}
		if (e.key === '/') {
			lastKeyWasSlash = Date.now();
		}

		const cmd = e.metaKey || e.ctrlKey;

		// Cmd+Shift shortcuts
		if (cmd && e.shiftKey) {
			if (e.code === 'KeyA') {
				e.preventDefault();
				goto(resolve('/appointments?new=true'));
				return;
			}
		}

		// Cmd shortcuts (new entities)
		if (cmd && !e.shiftKey) {
			if (e.key === 'o') {
				e.preventDefault();
				goto(resolve('/orders/new'));
				return;
			}
			if (e.key === 'a') {
				e.preventDefault();
				goto(resolve('/accounts/new'));
				return;
			}
			if (e.key === 'b') {
				e.preventDefault();
				goto(resolve('/brands/new'));
				return;
			}
		}

		// Shift shortcuts (secondary navigation)
		if (e.shiftKey && !cmd) {
			if (e.key === 'I') {
				e.preventDefault();
				goto(resolve('/inbox'));
				return;
			}
			if (e.key === 'A') {
				e.preventDefault();
				goto(resolve('/appointments'));
				return;
			}
			if (e.key === 'O') {
				e.preventDefault();
				goto(resolve('/organization'));
				return;
			}
			if (e.key === 'H') {
				e.preventDefault();
				showHelp = true;
				return;
			}
		}

		// Plain key shortcuts (navigation) — only if no other key was pressed recently
		if (!cmd && !e.shiftKey && !e.altKey) {
			const now = Date.now();
			const singleKeys: Record<string, string> = {
				o: '/orders',
				a: '/accounts',
				b: '/brands',
				r: '/reports',
				i: '/insight'
			};
			if (singleKeys[e.key] && now - lastNonShortcutKey > KEY_CHORD_WINDOW) {
				goto(resolve(singleKeys[e.key] as '/orders'));
				return;
			}
			// Track non-shortcut keypresses to prevent chords like "/a" from triggering
			if (!singleKeys[e.key]) {
				lastNonShortcutKey = now;
			}
		}
	}

	async function fileToBase64(file: File): Promise<string> {
		return new Promise((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => {
				const result = reader.result as string;
				resolve(result.split(',')[1]);
			};
			reader.onerror = reject;
			reader.readAsDataURL(file);
		});
	}

	function handleFileSelect(e: Event) {
		const input = e.target as HTMLInputElement;
		if (!input.files) return;
		for (const file of input.files) {
			const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
			attachedFiles = [...attachedFiles, { file, preview }];
		}
		input.value = '';
	}

	function removeFile(index: number) {
		const removed = attachedFiles[index];
		if (removed.preview) URL.revokeObjectURL(removed.preview);
		attachedFiles = attachedFiles.filter((_, i) => i !== index);
	}

	function formatFileSize(bytes: number): string {
		if (bytes < 1024) return `${bytes}B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}KB`;
		return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
	}

	function toggleVoice() {
		if (voiceMode) {
			exitVoiceMode();
		} else {
			enterVoiceMode();
		}
	}

	function enterVoiceMode() {
		cancelDictation();
		voiceMode = true;
		// We're inside a user-gesture handler here. Pre-unlock the audio
		// element so iOS Safari accepts later play() calls that occur
		// after awaited fetches (see playVoiceResponse).
		if (!unlockedAudio) {
			unlockedAudio = new Audio(UNLOCK_AUDIO_SRC);
			unlockedAudio.preload = 'auto';
		}
		unlockedAudio.play().catch(() => {});
		startListening();
	}

	function exitVoiceMode() {
		voiceMode = false;
		voiceState = 'idle';
		stopMicStream();
		if (currentAudio) {
			currentAudio.pause();
			currentAudio = null;
		}
		if (unlockedAudio) {
			unlockedAudio.pause();
		}
	}

	// Recording + transcription live in $lib/utils/voice-capture so this dock and
	// onboarding share one implementation. The loop below (speak → send → hear a
	// reply → listen again) is what's specific to voice *conversation* mode.
	let capture: VoiceCaptureHandle | null = null;

	async function startListening() {
		if (!voiceMode) return;
		voiceState = 'listening';
		capture = await startVoiceCapture({
			onState: (s) => {
				if (voiceMode) voiceState = s;
			},
			onResult: async (text) => {
				if (!voiceMode) return;
				await sendVoiceMessage(text);
			},
			// Nothing audible or transcription failed — keep the loop alive.
			onError: () => {
				if (voiceMode) startListening();
			}
		});
		// Null means mic access was refused; there's nothing to listen with.
		if (!capture && voiceMode) exitVoiceMode();
	}

	function stopMicStream() {
		capture?.cancel();
		capture = null;
	}

	// Dictation: one capture, transcript appended to the prompt for the user to
	// edit and send. Unlike voice mode, nothing is sent and nothing is spoken.
	let dictationState = $state<'idle' | 'listening' | 'processing'>('idle');
	let dictation: VoiceCaptureHandle | null = null;
	let dictationLevels = $state<number[]>([]);
	// Enough history to fill the widest prompt bar.
	const MAX_DICTATION_LEVELS = 300;

	async function toggleDictation() {
		if (dictationState !== 'idle') {
			dictation?.stop();
			dictation = null;
			return;
		}
		dictationState = 'listening';
		dictationLevels = [];
		dictation = await startVoiceCapture({
			onState: (s) => (dictationState = s),
			onLevel: (level) => {
				dictationLevels = [...dictationLevels.slice(-(MAX_DICTATION_LEVELS - 1)), level];
			},
			onResult: (text) => {
				dictationState = 'idle';
				dictation = null;
				appendToAiInput(text);
			},
			onError: (message) => {
				dictationState = 'idle';
				dictation = null;
				toast.error(message);
			}
		});
		if (!dictation) dictationState = 'idle';
	}

	function cancelDictation() {
		dictation?.cancel();
		dictation = null;
		dictationState = 'idle';
	}

	/** Dictation appends, so speaking twice builds one prompt. */
	function appendToAiInput(text: string) {
		if (!aiInputEl) return;
		const current = getAiInput();
		// eslint-disable-next-line svelte/no-dom-manipulating -- contenteditable element managed outside Svelte's reactive graph
		aiInputEl.innerText = current ? `${current} ${text}` : text;
		handleAiInput();
		focusAiInput();
	}

	async function sendVoiceMessage(text: string) {
		await conversation.sendMessage(text);
		void loadRecentConversations();
		if (!voiceMode) return;

		const allMsgs = $messages;
		const lastMsg = allMsgs[allMsgs.length - 1];
		if (lastMsg?.role === 'assistant') {
			await playVoiceResponse(lastMsg.content);
		} else {
			startListening();
		}
	}

	async function playVoiceResponse(text: string) {
		if (!voiceMode) return;
		voiceState = 'speaking';
		try {
			const res = await fetch('/api/voice', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text: text.slice(0, 1000), voiceId: $preferences.voiceId })
			});
			if (!res.ok) {
				startListening();
				return;
			}
			const blob = await res.blob();
			const url = URL.createObjectURL(blob);
			// Reuse the persistent unlocked element on iOS so play() can
			// succeed outside the original user-gesture window. Falls back
			// to a fresh element if voice mode was somehow entered without
			// the unlock running.
			const audio = unlockedAudio ?? new Audio();
			audio.src = url;
			currentAudio = audio;
			audio.onended = () => {
				currentAudio = null;
				URL.revokeObjectURL(url);
				// Resume listening after TTS finishes
				if (voiceMode) startListening();
				else voiceState = 'idle';
			};
			audio.play().catch(() => {
				// Browsers reject play() when called outside a user-gesture
				// context (e.g. iOS Safari after an awaited fetch). Treat as
				// end-of-playback and continue the voice loop.
				currentAudio = null;
				URL.revokeObjectURL(url);
				if (voiceMode) startListening();
				else voiceState = 'idle';
			});
		} catch {
			if (voiceMode) startListening();
			else voiceState = 'idle';
		}
	}

	async function sendAiMessage(text?: string) {
		const msg = text ?? getAiInput();
		if ((!msg && !hasAttachments) || $loading) return;
		if (!text) clearAiInput();
		focusAiInput();

		let files: FileAttachment[] | undefined;
		if (attachedFiles.length > 0) {
			files = await Promise.all(
				attachedFiles.map(async ({ file }) => ({
					name: file.name,
					type: file.type,
					data: await fileToBase64(file),
					size: file.size
				}))
			);
			attachedFiles = [];
		}

		await conversation.sendMessage(msg || 'What is this file?', files);
		// A first message creates a conversation, which is what flips the recents
		// button from disabled to enabled. Titles also land shortly after the
		// reply, so this refresh picks them up too.
		void loadRecentConversations();
	}
</script>

<svelte:window onkeydown={handleGlobalKeydown} onmousemove={handleMouseMove} />

{#if browser}
	<!-- Toaster is client-only — svelte-sonner calls setContext during child
	     render, which throws `lifecycle_outside_component` during SvelteKit SSR. -->
	<Toaster richColors position="top-center" />
	{#if data.session && !isAuthRoute}
		<NotificationToasts />
		<NotificationCenter open={notificationsOpen} onclose={() => (notificationsOpen = false)} />
		<SyncPanel />
		<SignOutWarning />
	{/if}
{/if}

{#if $navigating}
	<div class="fixed inset-x-0 top-0 z-[100] h-1">
		<div class="nav-progress h-full bg-accent"></div>
	</div>
{/if}

{#if isAuthRoute}
	{@render children()}
{:else}
	<div class="flex h-dvh flex-col overflow-hidden">
		<OfflineBanner />
		<!-- Full-width header -->
		<Navbar
			user={data.user}
			{orgDisplayName}
			{sidebarOpen}
			role={data.membership?.role ?? null}
			isBuyer={data.isBuyer === true}
			{isNxBlsr}
			isSystemAdmin={data.isSystemAdmin}
			{notificationsOpen}
			onsidebarToggle={() => (sidebarOpen = !sidebarOpen)}
			onNotificationsToggle={() => (notificationsOpen = !notificationsOpen)}
		/>

		<!-- Sidebar + Content below header. Both desktop (push) and mobile
		     (overlay) sidebars render in the DOM; Tailwind's `hidden lg:block`
		     / `lg:hidden` pick the right one based on actual viewport, so the
		     server-rendered HTML matches the client and there's no first-paint
		     flash from the media-query store seeding to false on SSR. -->
		<div class="flex flex-1 overflow-hidden">
			<div
				class="relative z-40 hidden h-full shrink-0 overflow-hidden [view-transition-name:tl-sidebar] lg:block {sidebarMounted
					? 'transition-all duration-300 ease-in-out'
					: 'lg:w-60'}"
				style={sidebarMounted
					? `width: ${sidebarOpen ? '240px' : '0px'}; opacity: ${sidebarOpen ? '1' : '0'}`
					: ''}
			>
				<div class="h-full w-60">
					<Sidebar
						mode="push"
						role={data.membership?.role ?? 'guest'}
						orgType={data.orgType}
						brandScope={data.brandScope}
						isBuyer={data.isBuyer}
						{isNxBlsr}
						isSystemAdmin={data.isSystemAdmin}
						bind:showHelp
					/>
				</div>
			</div>
			<!-- Mobile sidebar removed — bottom nav replaces it on mobile -->

			<!-- Main content -->
			<main
				bind:this={mainEl}
				class="flex-1 overflow-y-auto bg-background p-4 pb-32 sm:p-6 sm:pb-36"
			>
				{@render children()}
			</main>
		</div>

		{#if data.user?.id}
			<InstallPrompt userId={data.user.id} />
		{/if}
	</div>

	<!-- Fixed AI dock — outside overflow-hidden for iPad Safari fixed positioning -->
	{#if !data.isBuyer && (($isLgUp && (!hideAiDock || dockPeeking)) || (!$isLgUp && mobileAiDockOpen))}
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="pointer-events-none fixed right-0 bottom-0 left-0 z-30 flex flex-col items-center pb-6 [view-transition-name:tl-ai-dock] {sidebarMounted
				? `transition-[left] duration-300 ease-in-out ${sidebarOpen ? 'lg:left-60' : 'lg:left-0'}`
				: 'lg:left-60'}"
			transition:fly={{ y: 100, duration: 300 }}
			onmouseenter={() => {
				if (dockPeeking) clearTimeout(peekTimeout);
			}}
			onmouseleave={() => {
				if (dockPeeking && !dockFocused)
					peekTimeout = setTimeout(() => {
						if (!dockFocused) dockPeeking = false;
					}, 200);
			}}
			onfocusin={handleDockFocusIn}
			onfocusout={handleDockFocusOut}
		>
			<div class="pointer-events-auto w-full max-w-[754px] space-y-3 px-4">
				<!-- Conversation panel (separate floating panel above input) -->
				<!-- Collapsed, the panel shrinks to its header and tucks in behind the
				     prompt bar, which sits above it. Mirrors the onboarding preflight
				     panel in src/routes/onboarding/+page.svelte. -->
				<!-- Collapsed, the whole panel is the hit area to expand again — the
				     header row alone is too small a target. Guarded on chatPanelCollapsed
				     so clicks inside the expanded body do nothing. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				{#if aiPanelOpen && $messages.length > 0}
					<div
						onclick={() => {
							if (chatPanelCollapsed) chatPanelCollapsed = false;
						}}
						class="animate-in rounded-2xl bg-zinc-900 shadow-2xl ring-1 ring-white/10 transition-all duration-300 ease-out {chatPanelCollapsed
							? 'mx-5 -mb-11 cursor-pointer px-5 pt-2 pb-8'
							: ''}"
					>
						<div
							class="flex items-center justify-between {chatPanelCollapsed ? '' : 'px-5 pt-4 pb-2'}"
						>
							<span class="line-clamp-1 text-sm font-medium text-zinc-500"
								>{$conversationTitle ?? 'New conversation'}</span
							>
							<div class="flex items-center gap-1">
								<!-- Collapse to just this header. stopPropagation, or the click
								     bubbles to the header's expand handler and undoes itself. -->
								<button
									class:hidden={chatPanelCollapsed}
									class="rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 lg:p-1"
									onclick={(e) => {
										e.stopPropagation();
										chatPanelCollapsed = true;
									}}
									aria-label="Minimize chat"
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										class="h-4 w-4"
										fill="none"
										viewBox="0 0 24 24"
										stroke="currentColor"
										stroke-width="2"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14" />
									</svg>
								</button>
								<button
									class="rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 lg:p-1"
									onclick={() => {
										aiPanelOpen = false;
										chatPanelCollapsed = false;
										conversation.clear();
									}}
									aria-label="Close conversation"
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										class="h-4 w-4"
										fill="none"
										viewBox="0 0 24 24"
										stroke="currentColor"
										stroke-width="2"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
									</svg>
								</button>
							</div>
						</div>
						<!-- Body: collapses to zero height via grid-rows -->
						<div
							class="grid transition-all duration-300 ease-out {chatPanelCollapsed
								? 'grid-rows-[0fr] opacity-0'
								: 'grid-rows-[1fr] opacity-100'}"
						>
							<div
								bind:this={messagesContainer}
								class="max-h-[50dvh] space-y-3 overflow-y-auto px-5 pb-5"
								style={chatFontStyle}
							>
								{#each $messages as msg, i (i)}
									<div class="flex {msg.role === 'user' ? 'justify-end' : 'justify-start'}">
										<div
											class="max-w-[85%] rounded-2xl px-4 py-3 leading-relaxed {msg.role === 'user'
												? 'bg-zinc-700 text-zinc-100'
												: 'bg-zinc-800 text-zinc-100'}"
											style={chatFontStyle}
										>
											{#if msg.role === 'assistant'}
												<Markdown content={msg.content} />
											{:else}
												<p class="whitespace-pre-wrap">{msg.content}</p>
											{/if}
										</div>
									</div>
									{#if msg.role === 'assistant' && i === $messages.length - 1 && msg.suggestions?.length && !$loading}
										<div class="flex flex-wrap gap-2 pl-1">
											{#each msg.suggestions as suggestion (suggestion)}
												<button
													onclick={() => sendAiMessage(suggestion)}
													class="rounded-full border border-white/10 px-3 py-1.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
												>
													{suggestion}
												</button>
											{/each}
										</div>
									{/if}
								{/each}
								{#if $loading}
									<div class="flex justify-start">
										<div class="flex items-center gap-1.5 rounded-2xl bg-zinc-800 px-4 py-3">
											<div class="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-500"></div>
											<div
												class="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-500"
												style="animation-delay: 0.15s"
											></div>
											<div
												class="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-500"
												style="animation-delay: 0.3s"
											></div>
										</div>
									</div>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				<!-- Hidden file input -->
				<input
					bind:this={fileInput}
					type="file"
					multiple
					accept="image/*,.pdf,.csv,.txt,.json,.xlsx,.xls,.doc,.docx"
					onchange={handleFileSelect}
					class="hidden"
				/>

				<!-- Product selection bar -->
				{#if $selectedProductIds.length > 0}
					<div
						class="flex items-center justify-between rounded-2xl bg-zinc-900 px-5 py-3 shadow-2xl ring-1 ring-white/10"
					>
						<div class="flex items-center gap-3">
							<span class="text-sm text-zinc-300">{$selectedProductIds.length} Items selected</span>
							<button
								class="flex items-center gap-1 text-sm text-zinc-500 transition-colors hover:text-zinc-300"
								onclick={() => selectedProductIds.set([])}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-4 w-4"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
								>
									<circle cx="12" cy="12" r="10" />
									<path stroke-linecap="round" d="m15 9-6 6m0-6 6 6" />
								</svg>
								Clear
							</button>
						</div>
						<button
							class="rounded-xl bg-white px-5 py-2 text-sm font-medium text-zinc-900 transition-colors hover:bg-zinc-200"
							onclick={() => goto(resolve('/products/order'))}
						>
							Start Order
						</button>
					</div>
				{/if}

				<!-- Setup wizard question card — own container, sibling to input -->
				{#if $setupWizardState.active}
					<div class="rounded-2xl bg-zinc-900 px-5 py-4 shadow-2xl ring-1 ring-white/10">
						<SetupQuestionCard />
					</div>
				{/if}

				<!-- Input, with the typeahead floating over the conversation above it.
				     The panel is absolutely positioned so opening it never resizes or
				     displaces the conversation panel. -->
				<div class="relative">
					{#if aiSuggestions.length > 0}
						<div class="absolute right-0 bottom-full left-0 z-10 mb-3">
							<SuggestionPanel
								suggestions={aiSuggestions}
								activeIndex={suggestionIndex}
								onselect={sendSuggestion}
								onhover={(i) => (suggestionIndex = i)}
							/>
						</div>
					{/if}
					<!-- svelte-ignore a11y_click_events_have_key_events -->
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="cursor-text rounded-2xl bg-zinc-900 ring-1 ring-white/10 transition-shadow duration-200 {dockFocused
							? 'shadow-[0_10px_40px_rgba(0,0,0,0.5)]'
							: 'shadow-2xl'}"
						onclick={(e) => {
							if (!(e.target as HTMLElement).closest('button')) focusAiInput();
						}}
					>
						<!-- Mobile drag handle to close -->
						<button
							class="flex w-full items-center justify-center pt-2 pb-0 lg:hidden"
							onclick={(e) => {
								e.stopPropagation();
								mobileAiDockOpen = false;
							}}
							aria-label="Close AI dock"
						>
							<div class="h-1 w-10 rounded-full bg-zinc-600"></div>
						</button>
						<div class="px-5 pt-4 pb-3">
							<!-- Agent indicator -->
							{#if $activeAgent}
								<div class="mb-2 flex items-center gap-2">
									<span
										class="inline-flex items-center gap-1.5 rounded-full bg-blue-500/20 px-2.5 py-1 text-sm text-blue-400"
									>
										<svg
											xmlns="http://www.w3.org/2000/svg"
											class="h-3 w-3"
											fill="none"
											viewBox="0 0 24 24"
											stroke="currentColor"
											stroke-width="2"
										>
											<path
												stroke-linecap="round"
												stroke-linejoin="round"
												d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"
											/>
										</svg>
										{$activeAgent.name}
										<button
											onclick={() => conversation.setAgent(null)}
											aria-label="Clear agent"
											class="ml-0.5 hover:text-blue-200"
										>
											<svg
												xmlns="http://www.w3.org/2000/svg"
												class="h-3 w-3"
												fill="none"
												viewBox="0 0 24 24"
												stroke="currentColor"
												stroke-width="2"
											>
												<path
													stroke-linecap="round"
													stroke-linejoin="round"
													d="M6 18L18 6M6 6l12 12"
												/>
											</svg>
										</button>
									</span>
								</div>
							{/if}

							<!-- Recent conversations take over the prompt area: while the list
							     is open this is a picker, not an input. -->
							{#if showConversationList}
								<ConversationList
									conversations={recentConversations}
									ondelete={deleteConversation}
									onclose={() => (showConversationList = false)}
									onselect={async (id) => {
										showConversationList = false;
										aiPanelOpen = true;
										chatPanelCollapsed = false;
										await conversation.loadConversation(id, data.organization?.id);
									}}
								/>
							{:else}
								<!-- Text input row -->
								<div class="flex items-center gap-4">
									<div
										bind:this={aiInputEl}
										id="ai-dock-input"
										contenteditable="true"
										role="textbox"
										tabindex="0"
										aria-label="Ask anything about your business"
										aria-multiline="true"
										aria-controls={aiSuggestions.length > 0 ? 'ai-suggestion-list' : undefined}
										aria-activedescendant={suggestionIndex >= 0
											? `ai-suggestion-${suggestionIndex}`
											: undefined}
										onkeydown={handleAiKeydown}
										oninput={handleAiInput}
										onblur={closeSuggestions}
										class="ai-input max-h-40 min-h-6 flex-1 overflow-y-auto bg-transparent text-base leading-6 break-words text-zinc-100 outline-none"
										data-placeholder="Ask anything about your business..."
										style={chatFontStyle}
									></div>
								</div>
							{/if}

							<!-- Attached files -->
							{#if hasAttachments}
								<div class="mt-3 ml-10 flex flex-wrap gap-2">
									{#each attachedFiles as { file, preview }, i (i)}
										<div
											class="flex items-center gap-1.5 rounded-lg bg-zinc-800 px-2 py-1 ring-1 ring-white/5"
										>
											{#if preview}
												<img src={preview} alt={file.name} class="h-8 w-8 rounded object-cover" />
											{:else}
												<svg
													xmlns="http://www.w3.org/2000/svg"
													class="h-4 w-4 text-zinc-400"
													fill="none"
													viewBox="0 0 24 24"
													stroke="currentColor"
													stroke-width="2"
												>
													<path
														stroke-linecap="round"
														stroke-linejoin="round"
														d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
													/>
												</svg>
											{/if}
											<div class="flex flex-col">
												<span class="max-w-[120px] truncate text-[11px] font-medium text-zinc-300"
													>{file.name}</span
												>
												<span class="text-[10px] text-zinc-500">{formatFileSize(file.size)}</span>
											</div>
											<button
												onclick={() => removeFile(i)}
												class="ml-1 rounded-full p-0.5 text-zinc-500 transition-colors hover:text-red-400"
												aria-label="Remove file"
											>
												<svg
													xmlns="http://www.w3.org/2000/svg"
													class="h-3.5 w-3.5"
													fill="none"
													viewBox="0 0 24 24"
													stroke="currentColor"
													stroke-width="2"
												>
													<path
														stroke-linecap="round"
														stroke-linejoin="round"
														d="M6 18L18 6M6 6l12 12"
													/>
												</svg>
											</button>
										</div>
									{/each}
								</div>
							{/if}

							<!-- Toolbar row: +file & agent on left, mic/send on right -->
							<div class="mt-2 flex items-center justify-between">
								{#if dictationState !== 'idle'}
									<!-- Dictating: live waveform replaces the left-side tools -->
									<DictationWaveform levels={dictationLevels} class="mr-3 min-w-0 flex-1 pl-1" />
								{:else}
									<div class="flex items-center gap-1">
										<TooltipProvider delayDuration={500}>
											<Tooltip>
												<TooltipTrigger
													onclick={() => fileInput?.click()}
													disabled={$loading}
													class="rounded-lg p-2.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 disabled:opacity-50 lg:p-1.5"
													aria-label="Attach file"
												>
													<svg
														xmlns="http://www.w3.org/2000/svg"
														class="h-5 w-5"
														fill="none"
														viewBox="0 0 24 24"
														stroke="currentColor"
														stroke-width="1.5"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d="M12 4.5v15m7.5-7.5h-15"
														/>
													</svg>
												</TooltipTrigger>
												<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
													>Add files</TooltipContent
												>
											</Tooltip>
										</TooltipProvider>

										<div class="relative">
											<TooltipProvider delayDuration={500}>
												<Tooltip>
													<TooltipTrigger
														onclick={() => {
															showConversationList = !showConversationList;
														}}
														disabled={$loading || recentConversations.length === 0}
														class="rounded-lg p-2.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40 lg:p-1.5 {showConversationList
															? 'bg-zinc-800 text-zinc-200'
															: 'text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300'}"
														aria-label="Recent conversations"
													>
														<svg
															xmlns="http://www.w3.org/2000/svg"
															class="h-5 w-5"
															viewBox="0 0 24 24"
															fill="currentColor"
														>
															<path
																d="M8 4H21V6H8V4ZM4.5 6.5C3.67157 6.5 3 5.82843 3 5C3 4.17157 3.67157 3.5 4.5 3.5C5.32843 3.5 6 4.17157 6 5C6 5.82843 5.32843 6.5 4.5 6.5ZM4.5 13.5C3.67157 13.5 3 12.8284 3 12C3 11.1716 3.67157 10.5 4.5 10.5C5.32843 10.5 6 11.1716 6 12C6 12.8284 5.32843 13.5 4.5 13.5ZM4.5 20.4C3.67157 20.4 3 19.7284 3 18.9C3 18.0716 3.67157 17.4 4.5 17.4C5.32843 17.4 6 18.0716 6 18.9C6 19.7284 5.32843 20.4 4.5 20.4ZM8 11H21V13H8V11ZM8 18H21V20H8V18Z"
															/>
														</svg>
													</TooltipTrigger>
													<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
														>Recent conversations</TooltipContent
													>
												</Tooltip>
											</TooltipProvider>
										</div>

										{#if availableAgents.length > 0}
											<div class="relative">
												<button
													onclick={() => (showAgentPicker = !showAgentPicker)}
													class="rounded-lg p-2.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 lg:p-1.5 {$activeAgent
														? 'text-blue-400'
														: ''}"
													aria-label="Select agent"
												>
													<svg
														xmlns="http://www.w3.org/2000/svg"
														class="h-5 w-5"
														fill="none"
														viewBox="0 0 24 24"
														stroke="currentColor"
														stroke-width="1.5"
													>
														<path
															stroke-linecap="round"
															stroke-linejoin="round"
															d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z"
														/>
													</svg>
												</button>

												{#if showAgentPicker}
													<div
														class="absolute bottom-full left-0 mb-2 w-56 rounded-xl bg-zinc-800 p-2 shadow-xl ring-1 ring-white/10"
													>
														<button
															class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors {!$activeAgent
																? 'bg-zinc-700 text-zinc-100'
																: 'text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'}"
															onclick={() => {
																conversation.setAgent(null);
																showAgentPicker = false;
															}}
														>
															<span class="text-sm">Default Assistant</span>
														</button>
														{#each availableAgents as agent (agent.id)}
															<button
																class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors {$activeAgent?.id ===
																agent.id
																	? 'bg-zinc-700 text-zinc-100'
																	: 'text-zinc-400 hover:bg-zinc-700 hover:text-zinc-200'}"
																onclick={() => {
																	conversation.setAgent({
																		id: agent.id,
																		name: agent.name,
																		slug: agent.slug
																	});
																	showAgentPicker = false;
																}}
															>
																<div>
																	<span class="text-sm font-medium">{agent.name}</span>
																	{#if agent.description}
																		<p class="line-clamp-1 text-[11px] text-zinc-500">
																			{agent.description}
																		</p>
																	{/if}
																</div>
															</button>
														{/each}
													</div>
												{/if}
											</div>
										{/if}
									</div>
								{/if}

								<div class="flex shrink-0 items-center gap-3">
									{#if dictationState !== 'idle'}
										<TooltipProvider delayDuration={500}>
											<Tooltip>
												<TooltipTrigger
													onclick={cancelDictation}
													disabled={dictationState === 'processing'}
													class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full ring-1 ring-zinc-600 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 lg:h-9 lg:w-9"
													aria-label="Discard dictation"
												>
													<span class="h-3.5 w-3.5 rounded-sm bg-white"></span>
												</TooltipTrigger>
												<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
													>Discard</TooltipContent
												>
											</Tooltip>
										</TooltipProvider>
									{:else if !voiceMode}
										<!-- Dictation: speech fills the prompt, nothing is sent -->
										<TooltipProvider delayDuration={500}>
											<Tooltip>
												<TooltipTrigger
													onclick={toggleDictation}
													disabled={!$isOnline}
													class="rounded-lg p-2.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 disabled:cursor-not-allowed disabled:opacity-40 lg:p-1.5"
													aria-label="Dictate"
												>
													<svg
														xmlns="http://www.w3.org/2000/svg"
														class="h-5 w-5"
														viewBox="0 0 24 24"
														fill="currentColor"
													>
														<path
															d="M11.9998 3C10.3429 3 8.99976 4.34315 8.99976 6V10C8.99976 11.6569 10.3429 13 11.9998 13C13.6566 13 14.9998 11.6569 14.9998 10V6C14.9998 4.34315 13.6566 3 11.9998 3ZM11.9998 1C14.7612 1 16.9998 3.23858 16.9998 6V10C16.9998 12.7614 14.7612 15 11.9998 15C9.23833 15 6.99976 12.7614 6.99976 10V6C6.99976 3.23858 9.23833 1 11.9998 1ZM3.05469 11H5.07065C5.55588 14.3923 8.47329 17 11.9998 17C15.5262 17 18.4436 14.3923 18.9289 11H20.9448C20.4837 15.1716 17.1714 18.4839 12.9998 18.9451V23H10.9998V18.9451C6.82814 18.4839 3.51584 15.1716 3.05469 11Z"
														/>
													</svg>
												</TooltipTrigger>
												<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
													>Dictate</TooltipContent
												>
											</Tooltip>
										</TooltipProvider>
									{/if}
									{#if dictationState !== 'idle'}
										<!-- Dictating: accept stops recording and drops the transcript into the prompt -->
										<TooltipProvider delayDuration={500}>
											<Tooltip>
												<TooltipTrigger
													onclick={toggleDictation}
													disabled={dictationState === 'processing'}
													class="flex h-11 w-11 items-center justify-center rounded-full bg-white text-zinc-900 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed lg:h-9 lg:w-9"
													aria-label={dictationState === 'processing'
														? 'Transcribing'
														: 'Accept dictation'}
												>
													{#if dictationState === 'processing'}
														<div
															class="h-4 w-4 animate-spin rounded-full border-2 border-zinc-400 border-t-zinc-900"
														></div>
													{:else}
														<svg
															xmlns="http://www.w3.org/2000/svg"
															class="h-5 w-5"
															viewBox="0 0 24 24"
															fill="currentColor"
														>
															<path
																d="M9.9997 15.1709L19.1921 5.97852L20.6063 7.39273L9.9997 17.9993L3.63574 11.6354L5.04996 10.2212L9.9997 15.1709Z"
															/>
														</svg>
													{/if}
												</TooltipTrigger>
												<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
													>{dictationState === 'processing'
														? 'Transcribing'
														: 'Accept'}</TooltipContent
												>
											</Tooltip>
										</TooltipProvider>
									{:else if voiceMode}
										<!-- Voice mode active — always show voice button regardless of $loading -->
										<button
											onclick={toggleVoice}
											class="flex h-11 w-11 items-center justify-center rounded-full lg:h-9 lg:w-9 {voiceState ===
											'listening'
												? 'bg-blue-500 text-white'
												: voiceState === 'speaking'
													? 'bg-white text-zinc-900'
													: 'bg-zinc-600 text-white'}"
											aria-label="Stop voice mode"
										>
											{#if voiceState === 'processing'}
												<div
													class="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white"
												></div>
											{:else}
												<div class="flex items-center gap-[2px]">
													<span
														class="{voiceState === 'listening' || voiceState === 'speaking'
															? 'voice-bar'
															: ''} h-[8px] w-[3px] rounded-full bg-current"
													></span>
													<span
														class="{voiceState === 'listening' || voiceState === 'speaking'
															? 'voice-bar'
															: ''} h-[18px] w-[3px] rounded-full bg-current"
														style="animation-delay: 0.15s"
													></span>
													<span
														class="{voiceState === 'listening' || voiceState === 'speaking'
															? 'voice-bar'
															: ''} h-[12px] w-[3px] rounded-full bg-current"
														style="animation-delay: 0.3s"
													></span>
													<span
														class="{voiceState === 'listening' || voiceState === 'speaking'
															? 'voice-bar'
															: ''} h-[6px] w-[3px] rounded-full bg-current"
														style="animation-delay: 0.45s"
													></span>
												</div>
											{/if}
										</button>
									{:else if $loading}
										<div class="flex h-11 w-11 items-center justify-center lg:h-9 lg:w-9">
											<div
												class="h-5 w-5 animate-spin rounded-full border-2 border-zinc-600 border-t-zinc-300"
											></div>
										</div>
									{:else if hasAiInput || hasAttachments}
										<!-- Send button -->
										<button
											onclick={() => sendAiMessage()}
											disabled={!$isOnline}
											class="flex h-11 w-11 items-center justify-center rounded-full bg-white text-zinc-900 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40 lg:h-9 lg:w-9"
											aria-label={$isOnline ? 'Send message' : 'Offline — cannot send'}
										>
											<svg
												xmlns="http://www.w3.org/2000/svg"
												class="h-4 w-4"
												fill="none"
												viewBox="0 0 24 24"
												stroke="currentColor"
												stroke-width="2.5"
											>
												<path
													stroke-linecap="round"
													stroke-linejoin="round"
													d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18"
												/>
											</svg>
										</button>
									{:else}
										<!-- Voice idle: static wave icon -->
										<TooltipProvider delayDuration={500}>
											<Tooltip>
												<TooltipTrigger
													onclick={toggleVoice}
													disabled={!$isOnline}
													class="flex h-11 w-11 items-center justify-center rounded-full bg-white text-zinc-900 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40 lg:h-9 lg:w-9"
													aria-label={$isOnline ? 'Voice input' : 'Offline — voice unavailable'}
												>
													<div class="flex items-center gap-[2px]">
														<span class="h-[8px] w-[3px] rounded-full bg-current"></span>
														<span class="h-[18px] w-[3px] rounded-full bg-current"></span>
														<span class="h-[12px] w-[3px] rounded-full bg-current"></span>
														<span class="h-[6px] w-[3px] rounded-full bg-current"></span>
													</div>
												</TooltipTrigger>
												<TooltipContent side="bottom" sideOffset={6} class="px-2 py-1"
													>Voice mode</TooltipContent
												>
											</Tooltip>
										</TooltipProvider>
									{/if}
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	{/if}

	<!-- Mobile bottom nav — CSS hides on desktop, JS hides when AI dock is open -->
	<div class="lg:hidden {mobileAiDockOpen ? 'hidden' : ''}">
		<MobileBottomNav
			onAiToggle={() => (mobileAiDockOpen = true)}
			role={data.membership?.role ?? 'guest'}
			orgType={data.orgType}
			brandScope={data.brandScope}
			isBuyer={data.isBuyer}
			{isNxBlsr}
			isSystemAdmin={data.isSystemAdmin}
			userInitials={getUserInitials(data.user?.display_name)}
			onSignOut={handleSignOut}
			onHelp={() => (showHelp = true)}
		/>
	</div>
	<SearchDialog
		isBrandOrg={data.orgType === 'brand'}
		isBuyer={data.isBuyer === true}
		onassistantToggle={() => {
			const input = document.getElementById('ai-dock-input');
			if (input) input.focus();
		}}
	/>
{/if}

<style>
	@keyframes nav-progress-anim {
		0% {
			width: 0%;
		}
		50% {
			width: 70%;
		}
		100% {
			width: 95%;
		}
	}
	.nav-progress {
		animation: nav-progress-anim 2s ease-in-out infinite;
	}

	/* Contenteditable placeholder */
	.ai-input:empty::before {
		content: attr(data-placeholder);
		color: rgb(113 113 122); /* zinc-500 */
		pointer-events: none;
	}

	.ai-input:focus {
		outline: none;
	}

	/* Prevent pasting styled content */
	:global(.ai-input *) {
		font: inherit;
		color: inherit;
	}

	.voice-bar {
		animation: voice-wave 0.6s ease-in-out infinite alternate;
		will-change: transform;
	}

	@keyframes voice-wave {
		0% {
			transform: scaleY(0.4);
		}
		100% {
			transform: scaleY(1);
		}
	}

	/* Instant reset when animation class is removed */
	span:not(.voice-bar) {
		animation: none !important;
		transform: scaleY(1) !important;
	}
</style>
