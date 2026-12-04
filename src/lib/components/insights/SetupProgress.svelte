<script lang="ts">
	/**
	 * What is still missing on the Insights setup screen (SCO-227). Same card as
	 * the onboarding preflight rail; each one links to where you add that thing.
	 */
	import { resolve } from '$app/paths';
	import type { SetupCard } from '$lib/utils/setup-cards.js';

	let { cards }: { cards: SetupCard[] } = $props();

	const HREF: Record<SetupCard['key'], string> = {
		members: resolve('/organization/members'),
		accounts: resolve('/accounts/new'),
		products: resolve('/products/new')
	};
</script>

{#if cards.length}
	<div class="mb-6 space-y-2">
		{#each cards as card (card.key)}
			<!-- eslint-disable svelte/no-navigation-without-resolve -- HREF holds resolve()d paths -->
			<a
				href={HREF[card.key]}
				class="group flex items-center gap-3 rounded-xl bg-muted px-4 py-3 transition-colors duration-200 ease-out hover:bg-muted/70"
			>
				<span class="w-7 shrink-0 text-xl font-semibold tabular-nums">0</span>
				<span class="min-w-0">
					<span class="block text-sm text-foreground">{card.label}</span>
					<span
						class="block text-sm text-muted-foreground underline decoration-transparent decoration-dotted underline-offset-4 transition-[text-decoration-color] duration-200 ease-out group-hover:decoration-current"
						>{card.note}</span
					>
				</span>
			</a>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{/each}
	</div>
{/if}
