<script lang="ts">
	/**
	 * What is still missing on the Insights setup screen (SCO-227). Same card as
	 * the onboarding preflight rail; each one links to where you add that thing,
	 * and takes a dropped file to import it there and then.
	 */
	import { resolve } from '$app/paths';
	import type { SetupCard } from '$lib/utils/setup-cards.js';

	let {
		cards,
		ondropfile
	}: {
		cards: SetupCard[];
		/** A file dropped on a card. Without it the cards are links only. */
		ondropfile?: (key: SetupCard['key'], file: File) => void;
	} = $props();

	const HREF: Record<SetupCard['key'], string> = {
		members: resolve('/organization/members'),
		accounts: resolve('/accounts/new'),
		products: resolve('/products/new')
	};

	// The card a file is being dragged over, so it can say what a drop does.
	let overKey = $state<SetupCard['key'] | null>(null);

	function carriesFile(e: DragEvent): boolean {
		return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
	}

	function onDragOver(e: DragEvent, key: SetupCard['key']) {
		if (!ondropfile || !carriesFile(e)) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
		overKey = key;
	}

	function onDragLeave(e: DragEvent, key: SetupCard['key']) {
		// Moving between the card's own children fires leave too; only clear
		// once the pointer is really outside the card.
		const to = e.relatedTarget as Node | null;
		if (to && (e.currentTarget as HTMLElement).contains(to)) return;
		if (overKey === key) overKey = null;
	}

	function onDrop(e: DragEvent, key: SetupCard['key']) {
		if (!ondropfile || !carriesFile(e)) return;
		e.preventDefault();
		overKey = null;
		const file = e.dataTransfer?.files?.[0];
		if (file) ondropfile(key, file);
	}
</script>

{#if cards.length}
	<div class="mb-6 space-y-2">
		{#each cards as card (card.key)}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- HREF holds resolve()d paths -->
			<a
				href={HREF[card.key]}
				ondragover={(e) => onDragOver(e, card.key)}
				ondragleave={(e) => onDragLeave(e, card.key)}
				ondrop={(e) => onDrop(e, card.key)}
				class="group flex items-center gap-3 rounded-xl px-4 py-3 transition-colors duration-200 ease-out hover:bg-muted/70 {overKey ===
				card.key
					? 'bg-muted/70'
					: 'bg-muted'}"
			>
				<span class="w-7 shrink-0 text-xl font-semibold tabular-nums">0</span>
				<span class="min-w-0">
					<span class="block text-sm text-foreground">{card.label}</span>
					<span
						class="block text-sm text-muted-foreground underline decoration-transparent decoration-dotted underline-offset-4 transition-[text-decoration-color] duration-200 ease-out group-hover:decoration-current"
						>{overKey === card.key ? 'Drop to import' : card.note}</span
					>
				</span>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/each}
	</div>
{/if}
