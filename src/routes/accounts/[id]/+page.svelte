<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import LongArrow from '$lib/components/ui/long-arrow.svelte';
	import { formatPhone } from '$lib/utils/phone';
	import { supabase } from '$lib/supabase.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import {
		Card,
		CardHeader,
		CardTitle,
		CardContent,
		CardFooter
	} from '$lib/components/ui/card/index.js';
	import { SelectField } from '$lib/components/ui/select/index.js';
	import { acceptedPaymentMethods, paymentMethodLabel } from '$lib/payment-methods';
	import { toast } from 'svelte-sonner';
	import { superForm } from 'sveltekit-superforms';
	import { zod4Client } from 'sveltekit-superforms/adapters';
	import { accountNoteSchema } from '$lib/schemas/account-note';
	import type { Account } from '$lib/types/database.js';
	import type { AccountHealth } from '$lib/server/account-health.js';
	import { entityContext } from '$lib/stores/entityContext.js';

	let { data } = $props();
	const account = $derived(data.account as Account);

	$effect(() => {
		const a = account;
		const health = (data.accountHealth as AccountHealth | null)?.label ?? 'unknown';
		entityContext.set({
			type: 'account',
			id: a.id,
			summary: `Account: ${a.business_name} | ${[a.city, a.state].filter(Boolean).join(', ') || 'No location'} | Health: ${health} | ${data.brandSummaries?.length ?? 0} brands`
		});
		return () => entityContext.set({ type: null, id: null, summary: null });
	});
	const canEdit = $derived(data.membership?.role !== 'guest');
	const isBrandOrg = $derived(data.orgType === 'brand');

	// Shared account notes (SCO-228)
	const notes = $derived(data.notes ?? []);
	// The note whose delete is in flight, so its button cannot submit twice.
	let deletingNoteId = $state<string | null>(null);

	// svelte-ignore state_referenced_locally
	const {
		form: noteData,
		errors: noteErrors,
		enhance: noteEnhance,
		submitting: noteSubmitting
	} = superForm(data.noteForm, {
		id: 'account-note',
		validators: zod4Client(accountNoteSchema),
		validationMethod: 'onblur',
		resetForm: true,
		onUpdated: ({ form }) => {
			if (form.message === 'Note added') toast.success('Note added');
		},
		// The action's server error is fail(500, { form, message }): the message
		// sits beside the form, so onUpdated never sees it.
		onResult: ({ result }) => {
			if (result.type === 'failure' && result.status >= 500) {
				toast.error('Could not add the note. Try again.');
			}
		},
		onError: () => toast.error('Could not add the note. Try again.')
	});

	// Buyer invite dialog state
	let showInviteDialog = $state(false);
	let inviteEmail = $state('');
	let inviteBrandIds = $state<string[]>([]);
	let inviteLoading = $state(false);
	let inviteError = $state('');
	let inviteSuccess = $state('');
	let copiedInviteId = $state('');

	function copyInviteLink(token: string, id: string) {
		const url = `${window.location.origin}/buyer-invite/${token}`;
		navigator.clipboard.writeText(url);
		copiedInviteId = id;
		setTimeout(() => {
			copiedInviteId = '';
		}, 2000);
	}

	async function sendBuyerInvite() {
		inviteError = '';
		inviteSuccess = '';
		inviteLoading = true;

		try {
			const res = await fetch('/api/buyer-invite/send', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					email: inviteEmail,
					accountId: account.id,
					brandIds: inviteBrandIds
				})
			});

			if (!res.ok) {
				const result = await res.json();
				inviteError = result.error ?? 'Failed to send invitation';
				return;
			}

			const result = await res.json();
			inviteSuccess = `Invitation sent! Share this link: ${window.location.origin}/buyer-invite/${result.token}`;
			inviteEmail = '';
			inviteBrandIds = [];
			invalidateAll();
		} catch {
			inviteError = 'An unexpected error occurred';
		} finally {
			inviteLoading = false;
		}
	}

	function toggleBrandId(brandId: string) {
		if (inviteBrandIds.includes(brandId)) {
			inviteBrandIds = inviteBrandIds.filter((id) => id !== brandId);
		} else {
			inviteBrandIds = [...inviteBrandIds, brandId];
		}
	}

	async function removeBuyerUser(userId: string) {
		await supabase.from('account_users').delete().eq('id', userId);
		invalidateAll();
	}
	type BrandSummary = { id: string; name: string; orderCount: number; totalSales: number };
	const brandSummaries = $derived(data.brandSummaries as BrandSummary[]);
	const health = $derived(data.accountHealth as AccountHealth | null);

	type ActivityItem = {
		type: string;
		id: string;
		title: string;
		subtitle: string | null;
		date: string;
		status?: string;
	};
	const activity = $derived((data.activity ?? []) as ActivityItem[]);

	const activityIcons: Record<string, string> = {
		order:
			'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
		appointment:
			'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
		email:
			'M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z'
	};

	const activityColors: Record<string, string> = {
		order: 'bg-blue-50 text-blue-600',
		appointment: 'bg-violet-50 text-violet-600',
		email: 'bg-emerald-50 text-emerald-600',
		note: 'bg-violet-50 text-violet-600'
	};

	const healthColors: Record<string, string> = {
		excellent: 'text-emerald-600',
		good: 'text-blue-600',
		fair: 'text-amber-600',
		at_risk: 'text-red-600',
		inactive: 'text-zinc-500',
		new: 'text-violet-600'
	};

	const healthBadgeColors: Record<string, string> = {
		excellent: 'bg-emerald-50 text-emerald-700',
		good: 'bg-blue-50 text-blue-700',
		fair: 'bg-amber-50 text-amber-700',
		at_risk: 'bg-red-50 text-red-700',
		inactive: 'bg-zinc-100 text-zinc-500',
		new: 'bg-violet-50 text-violet-700'
	};

	// Tags
	type TagAssignment = {
		id: string;
		tag_id: string;
		account_tags?: { id: string; name: string; color: string };
	};
	type AvailableTag = { id: string; name: string; color: string; sort_order: number };
	const tagAssignments = $derived((data.tagAssignments ?? []) as TagAssignment[]);
	const availableTags = $derived((data.availableTags ?? []) as AvailableTag[]);
	const assignedTagIds = $derived(new Set(tagAssignments.map((t) => t.tag_id)));

	const tagColorMap: Record<string, string> = {
		amber: 'bg-amber-50 text-amber-700 border-amber-200',
		red: 'bg-red-50 text-red-700 border-red-200',
		violet: 'bg-violet-50 text-violet-700 border-violet-200',
		blue: 'bg-blue-50 text-blue-700 border-blue-200',
		zinc: 'bg-zinc-100 text-zinc-600 border-zinc-200',
		emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200'
	};

	async function toggleTag(tagId: string) {
		if (assignedTagIds.has(tagId)) {
			const assignment = tagAssignments.find((t) => t.tag_id === tagId);
			if (assignment) {
				await supabase.from('account_tag_assignments').delete().eq('id', assignment.id);
			}
		} else {
			await supabase.from('account_tag_assignments').insert({
				account_id: account.id,
				tag_id: tagId,
				assigned_by: data.user?.id
			});
		}
		invalidateAll();
	}

	// Locations
	type AccountLocation = {
		id: string;
		account_id: string;
		label: string;
		contact_first_name: string | null;
		contact_last_name: string | null;
		contact_email: string | null;
		phone: string | null;
		address_line1: string | null;
		address_line2: string | null;
		city: string | null;
		state: string | null;
		zip: string | null;
		country: string | null;
		notes: string | null;
		is_default: boolean;
		sort_order: number | null;
	};
	const locations = $derived((data.locations ?? []) as AccountLocation[]);

	// Shape of the form fields for add/edit. `editingLocationId === null`
	// means we're creating a new location; non-null = editing that one.
	let locationFormOpen = $state(false);
	let editingLocationId = $state<string | null>(null);
	let locFields = $state({
		label: '',
		contact_first_name: '',
		contact_last_name: '',
		contact_email: '',
		phone: '',
		address_line1: '',
		address_line2: '',
		city: '',
		state: '',
		zip: '',
		country: 'US',
		notes: ''
	});
	let locationError = $state('');

	function openAddLocation() {
		editingLocationId = null;
		locFields = {
			label: '',
			contact_first_name: '',
			contact_last_name: '',
			contact_email: '',
			phone: '',
			address_line1: '',
			address_line2: '',
			city: '',
			state: '',
			zip: '',
			country: 'US',
			notes: ''
		};
		locationError = '';
		locationFormOpen = true;
	}

	function openEditLocation(loc: AccountLocation) {
		editingLocationId = loc.id;
		locFields = {
			label: loc.label ?? '',
			contact_first_name: loc.contact_first_name ?? '',
			contact_last_name: loc.contact_last_name ?? '',
			contact_email: loc.contact_email ?? '',
			phone: loc.phone ?? '',
			address_line1: loc.address_line1 ?? '',
			address_line2: loc.address_line2 ?? '',
			city: loc.city ?? '',
			state: loc.state ?? '',
			zip: loc.zip ?? '',
			country: loc.country ?? 'US',
			notes: loc.notes ?? ''
		};
		locationError = '';
		locationFormOpen = true;
	}

	function cancelLocationForm() {
		locationFormOpen = false;
		editingLocationId = null;
	}

	let editing = $state(false);
	let businessName = $state('');
	let contactFirstName = $state('');
	let contactLastName = $state('');
	let contactEmail = $state('');
	let phone = $state('');
	let addressLine1 = $state('');
	let addressLine2 = $state('');
	let city = $state('');
	let accountState = $state('');
	let zip = $state('');
	let commissionRateOverride = $state('');
	let orderMinimumOverride = $state('');
	// Picker holds the chosen org-shipping-method's id locally. Only the
	// method's name is persisted to accounts.shipping_method (free-text).
	// The legacy accounts.shipping_method_id FK was dropped in
	// 20260426000001 because it only resolved to organization_shipping_methods
	// and didn't generalize to manual brands owned by rep orgs.
	let shippingMethodId = $state('');
	let error = $state('');
	let loading = $state(false);

	const shippingMethods = $derived(
		(data.shippingMethods ?? []) as Array<{ id: string; name: string }>
	);
	const shippingMethodItems = $derived([
		{ value: '', label: 'Use org default' },
		...shippingMethods.map((m) => ({ value: m.id, label: m.name }))
	]);

	const canEditAccount = $derived(data.canEditAccount === true && canEdit);
	const paymentItems = $derived(
		acceptedPaymentMethods(data.acceptedPaymentMethods ?? [], account.payment_preference).map(
			(m) => ({ value: m.code, label: m.label })
		)
	);
	let paymentPrefForm: HTMLFormElement | null = $state(null);
	let paymentPrefValue = $derived(account.payment_preference ?? '');

	function startEdit() {
		businessName = account.business_name;
		contactFirstName = account.contact_first_name ?? '';
		contactLastName = account.contact_last_name ?? '';
		contactEmail = account.contact_email ?? '';
		phone = account.phone ?? '';
		addressLine1 = account.address_line1 ?? '';
		addressLine2 = account.address_line2 ?? '';
		city = account.city ?? '';
		accountState = account.state ?? '';
		zip = account.zip ?? '';
		commissionRateOverride =
			account.commission_rate_override === null || account.commission_rate_override === undefined
				? ''
				: String(account.commission_rate_override);
		orderMinimumOverride =
			account.order_minimum_override === null || account.order_minimum_override === undefined
				? ''
				: String(account.order_minimum_override);
		// Pre-select the picker by matching the persisted free-text against the
		// org's current methods list.
		shippingMethodId =
			(account.shipping_method
				? shippingMethods.find((m) => m.name === account.shipping_method)?.id
				: undefined) ?? '';
		editing = true;
	}

	function parseOverrideNumber(raw: string): number | null {
		const trimmed = raw.trim();
		if (trimmed === '') return null;
		const n = Number(trimmed);
		return Number.isFinite(n) ? n : null;
	}

	async function handleSave() {
		error = '';
		loading = true;

		const commissionOverride = parseOverrideNumber(commissionRateOverride);
		const minimumOverride = parseOverrideNumber(orderMinimumOverride);

		if (commissionRateOverride.trim() !== '' && commissionOverride === null) {
			error = 'Commission rate override must be a number or empty';
			loading = false;
			return;
		}
		if (commissionOverride !== null && (commissionOverride < 0 || commissionOverride > 100)) {
			error = 'Commission rate override must be between 0 and 100';
			loading = false;
			return;
		}
		if (orderMinimumOverride.trim() !== '' && minimumOverride === null) {
			error = 'Order minimum override must be a number or empty';
			loading = false;
			return;
		}
		if (minimumOverride !== null && minimumOverride < 0) {
			error = 'Order minimum override must be 0 or more';
			loading = false;
			return;
		}

		const selectedMethod = shippingMethodId
			? shippingMethods.find((m) => m.id === shippingMethodId)
			: null;
		const shippingMethodTextValue = selectedMethod ? selectedMethod.name : null;

		const { error: err } = await supabase
			.from('accounts')
			.update({
				business_name: businessName,
				contact_first_name: contactFirstName || null,
				contact_last_name: contactLastName || null,
				contact_email: contactEmail || null,
				phone: phone || null,
				address_line1: addressLine1 || null,
				address_line2: addressLine2 || null,
				city: city || null,
				state: accountState || null,
				zip: zip || null,
				commission_rate_override: commissionOverride,
				order_minimum_override: minimumOverride,
				shipping_method: shippingMethodTextValue,
				updated_at: new Date().toISOString()
			})
			.eq('id', account.id);

		loading = false;
		if (err) {
			error = err.message;
		} else {
			editing = false;
			invalidateAll();
		}
	}

	async function toggleActive() {
		await supabase
			.from('accounts')
			.update({ is_active: !account.is_active, updated_at: new Date().toISOString() })
			.eq('id', account.id);
		invalidateAll();
	}

	function fmt(value: number): string {
		return new Intl.NumberFormat('en-US', {
			style: 'currency',
			currency: 'USD',
			minimumFractionDigits: 0,
			maximumFractionDigits: 0
		}).format(value);
	}

	// Compact currency for sub-values: >= $10,000 renders as "$12.3K" / "$1.2M"
	// so the secondary line doesn't dominate the primary YTD number.
	function fmtCompact(value: number): string {
		if (value >= 1_000_000) {
			return `$${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
		}
		if (value >= 10_000) {
			return `$${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
		}
		return fmt(value);
	}
</script>

<div class="space-y-6">
	<!-- Action bar -->
	<div class="flex items-center justify-between">
		<Button variant="ghost" size="sm" href="/accounts"><LongArrow direction="left" /> Back</Button>
		{#if canEdit && !editing}
			<div class="flex gap-2">
				<Button variant="outline" size="sm" onclick={toggleActive}>
					{account.is_active ? 'Deactivate' : 'Activate'}
				</Button>
				<Button size="sm" onclick={startEdit}>Edit</Button>
			</div>
		{/if}
	</div>

	<!-- Entity header: title + status chip; email subtitle when set -->
	<header class="space-y-1">
		<div class="flex items-center gap-2">
			<h1 class="text-3xl">{account.business_name}</h1>
			<Badge variant={account.is_active ? 'success' : 'secondary'}>
				{account.is_active ? 'Active' : 'Inactive'}
			</Badge>
		</div>
		{#if account.contact_email}
			<p class="text-sm text-muted-foreground">
				<a href={`mailto:${account.contact_email}`} class="hover:text-foreground"
					>{account.contact_email}</a
				>
			</p>
		{/if}
	</header>

	<!-- Tags -->
	{#if availableTags.length > 0}
		<div class="flex flex-wrap items-center gap-2">
			{#each availableTags as tag (tag.id)}
				{@const isAssigned = assignedTagIds.has(tag.id)}
				<button
					onclick={() => toggleTag(tag.id)}
					class="inline-flex items-center rounded-full border px-3 py-1 text-sm font-medium transition-colors {isAssigned
						? (tagColorMap[tag.color] ?? tagColorMap.zinc)
						: 'border-dashed border-muted-foreground/30 text-muted-foreground hover:border-muted-foreground/50'}"
				>
					{tag.name}
				</button>
			{/each}
		</div>
	{/if}

	<div class="grid gap-6 lg:grid-cols-[1fr_400px]">
		<!-- Left column: Details -->
		<div class="space-y-6">
			<Card>
				<CardContent class="pt-6">
					{#if error}
						<div class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
							{error}
						</div>
					{/if}

					{#if editing}
						<form
							id="edit-form"
							onsubmit={(e) => {
								e.preventDefault();
								handleSave();
							}}
							class="space-y-4"
						>
							<div class="space-y-2">
								<Label for="business-name">Business name *</Label>
								<Input id="business-name" bind:value={businessName} required />
							</div>
							<div class="grid gap-4 sm:grid-cols-3">
								<div class="space-y-2">
									<Label for="contact-first-name">First name</Label>
									<Input id="contact-first-name" bind:value={contactFirstName} />
								</div>
								<div class="space-y-2">
									<Label for="contact-last-name">Last name</Label>
									<Input id="contact-last-name" bind:value={contactLastName} />
								</div>
								<div class="space-y-2">
									<Label for="contact-email">Email</Label>
									<Input id="contact-email" type="email" bind:value={contactEmail} />
								</div>
							</div>
							<div class="space-y-2">
								<Label for="phone">Phone</Label>
								<Input
									id="phone"
									bind:value={phone}
									oninput={(e) =>
										(phone = formatPhone((e.currentTarget as HTMLInputElement).value))}
								/>
							</div>
							<div class="space-y-2">
								<Label for="address1">Address line 1</Label>
								<Input id="address1" bind:value={addressLine1} />
							</div>
							<div class="space-y-2">
								<Label for="address2">Address line 2</Label>
								<Input id="address2" bind:value={addressLine2} />
							</div>
							<div class="grid gap-4 sm:grid-cols-3">
								<div class="space-y-2">
									<Label for="city">City</Label>
									<Input id="city" bind:value={city} />
								</div>
								<div class="space-y-2">
									<Label for="state">State</Label>
									<Input id="state" bind:value={accountState} />
								</div>
								<div class="space-y-2">
									<Label for="zip">ZIP</Label>
									<Input id="zip" bind:value={zip} />
								</div>
							</div>
							<div class="space-y-3 border-t pt-4">
								<div>
									<p class="text-sm font-medium">Order overrides</p>
									<p class="mt-0.5 text-sm text-muted-foreground">
										Leave blank to use the org defaults from /organization/orders.
									</p>
								</div>
								<div class="grid gap-4 sm:grid-cols-2">
									<div class="space-y-2">
										<Label for="commission-override">Commission rate</Label>
										<div class="flex items-center gap-2">
											<Input
												id="commission-override"
												type="number"
												min={0}
												max={100}
												step={0.25}
												bind:value={commissionRateOverride}
												placeholder="—"
												class="w-28"
											/>
											<span class="text-sm text-muted-foreground">%</span>
										</div>
									</div>
									<div class="space-y-2">
										<Label for="minimum-override">Order minimum</Label>
										<div class="flex items-center gap-2">
											<span class="text-sm text-muted-foreground">$</span>
											<Input
												id="minimum-override"
												type="number"
												min={0}
												step={0.01}
												bind:value={orderMinimumOverride}
												placeholder="—"
												class="w-40"
											/>
										</div>
									</div>
								</div>
								<div class="space-y-2">
									<Label for="shipping-method-override">Shipping method</Label>
									<SelectField
										bind:value={shippingMethodId}
										items={shippingMethodItems}
										placeholder="Use org default"
										class="w-full"
									/>
								</div>
							</div>
						</form>
					{:else}
						<dl class="space-y-4">
							<div class="grid gap-4 sm:grid-cols-2">
								<div>
									<dt class="text-sm font-medium text-muted-foreground">Contact</dt>
									<dd class="mt-1">
										{[account.contact_first_name, account.contact_last_name]
											.filter(Boolean)
											.join(' ') || '—'}
									</dd>
									{#if account.contact_email}
										<dd class="mt-0.5 text-sm text-muted-foreground">{account.contact_email}</dd>
									{/if}
								</div>
								<div>
									<dt class="text-sm font-medium text-muted-foreground">Phone</dt>
									<dd class="mt-1">{account.phone ?? '—'}</dd>
								</div>
							</div>
							<div>
								<dt class="text-sm font-medium text-muted-foreground">Payment preference</dt>
								<dd class="mt-1">
									{#if canEditAccount && paymentItems.length > 0}
										<form
											bind:this={paymentPrefForm}
											method="POST"
											action="?/updatePaymentPreference"
											use:enhance={() => {
												return async ({ result, update }) => {
													if (result.type === 'success') {
														toast.success('Payment preference updated');
													} else if (result.type === 'failure') {
														const msg =
															(result.data as { message?: string } | undefined)?.message ??
															'Could not update payment preference.';
														toast.error(msg);
														paymentPrefValue = account.payment_preference ?? '';
													}
													await update();
												};
											}}
										>
											<input type="hidden" name="code" value={paymentPrefValue} />
											<SelectField
												bind:value={paymentPrefValue}
												items={paymentItems}
												placeholder="Not set"
												class="min-w-[240px]"
												onValueChange={(v) => {
													paymentPrefValue = v;
													queueMicrotask(() => paymentPrefForm?.requestSubmit());
												}}
											/>
										</form>
									{:else}
										<span>{paymentMethodLabel(account.payment_preference)}</span>
									{/if}
								</dd>
							</div>
							{#if account.commission_rate_override !== null || account.order_minimum_override !== null || account.shipping_method}
								<div>
									<dt class="text-sm font-medium text-muted-foreground">Order overrides</dt>
									<dd class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
										{#if account.commission_rate_override !== null}
											<span>{account.commission_rate_override}% commission</span>
										{/if}
										{#if account.order_minimum_override !== null}
											<span>${account.order_minimum_override} minimum</span>
										{/if}
										{#if account.shipping_method}
											<span>{account.shipping_method} shipping</span>
										{/if}
									</dd>
								</div>
							{/if}
						</dl>
					{/if}
				</CardContent>
				{#if editing}
					<CardFooter class="justify-between">
						<Button variant="outline" onclick={() => (editing = false)}>Cancel</Button>
						<Button type="submit" form="edit-form" {loading}>Save Changes</Button>
					</CardFooter>
				{/if}
			</Card>

			<!-- Locations -->
			<Card>
				<CardHeader>
					<div class="flex items-center justify-between">
						<CardTitle class="text-base">Locations</CardTitle>
						{#if canEdit && !locationFormOpen}
							<button
								class="inline-flex cursor-pointer items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
								onclick={openAddLocation}
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-4 w-4"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
									stroke-width="2"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
								</svg>
								Add Location
							</button>
						{/if}
					</div>
				</CardHeader>
				<CardContent>
					{#if locationError}
						<div class="mb-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
							{locationError}
						</div>
					{/if}

					{#if locationFormOpen}
						<form
							method="POST"
							action={editingLocationId ? '?/updateLocation' : '?/addLocation'}
							use:enhance={() => {
								return async ({ result, update }) => {
									if (result.type === 'failure') {
										locationError = (result.data as { message?: string })?.message ?? 'Save failed';
									} else {
										locationFormOpen = false;
										editingLocationId = null;
									}
									await update({ reset: false });
								};
							}}
							class="mb-6 space-y-3 rounded-lg border bg-muted/30 p-4"
						>
							{#if editingLocationId}
								<input type="hidden" name="id" value={editingLocationId} />
							{/if}
							<div class="grid gap-3 sm:grid-cols-2">
								<div class="space-y-1.5 sm:col-span-2">
									<Label for="loc-label">Label *</Label>
									<Input
										id="loc-label"
										name="label"
										required
										placeholder="Primary, Warehouse, Showroom…"
										bind:value={locFields.label}
									/>
								</div>
								<div class="space-y-1.5">
									<Label for="loc-first">Contact first name</Label>
									<Input
										id="loc-first"
										name="contact_first_name"
										bind:value={locFields.contact_first_name}
									/>
								</div>
								<div class="space-y-1.5">
									<Label for="loc-last">Contact last name</Label>
									<Input
										id="loc-last"
										name="contact_last_name"
										bind:value={locFields.contact_last_name}
									/>
								</div>
								<div class="space-y-1.5">
									<Label for="loc-email">Email</Label>
									<Input
										id="loc-email"
										type="email"
										name="contact_email"
										bind:value={locFields.contact_email}
									/>
								</div>
								<div class="space-y-1.5">
									<Label for="loc-phone">Phone</Label>
									<Input
										id="loc-phone"
										name="phone"
										bind:value={locFields.phone}
										oninput={(e) =>
											(locFields.phone = formatPhone((e.currentTarget as HTMLInputElement).value))}
									/>
								</div>
								<div class="space-y-1.5 sm:col-span-2">
									<Label for="loc-addr1">Address line 1</Label>
									<Input id="loc-addr1" name="address_line1" bind:value={locFields.address_line1} />
								</div>
								<div class="space-y-1.5 sm:col-span-2">
									<Label for="loc-addr2">Address line 2</Label>
									<Input id="loc-addr2" name="address_line2" bind:value={locFields.address_line2} />
								</div>
								<div class="space-y-1.5">
									<Label for="loc-city">City</Label>
									<Input id="loc-city" name="city" bind:value={locFields.city} />
								</div>
								<div class="space-y-1.5">
									<Label for="loc-state">State</Label>
									<Input id="loc-state" name="state" bind:value={locFields.state} />
								</div>
								<div class="space-y-1.5">
									<Label for="loc-zip">Zip</Label>
									<Input id="loc-zip" name="zip" bind:value={locFields.zip} />
								</div>
								<div class="space-y-1.5">
									<Label for="loc-country">Country</Label>
									<Input id="loc-country" name="country" bind:value={locFields.country} />
								</div>
								<div class="space-y-1.5 sm:col-span-2">
									<Label for="loc-notes">Notes</Label>
									<textarea
										id="loc-notes"
										name="notes"
										rows="2"
										class="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
										bind:value={locFields.notes}
									></textarea>
								</div>
							</div>
							<div class="flex justify-end gap-2">
								<Button variant="outline" type="button" onclick={cancelLocationForm}>Cancel</Button>
								<Button type="submit">{editingLocationId ? 'Save changes' : 'Add location'}</Button>
							</div>
						</form>
					{/if}

					{#if locations.length === 0 && !locationFormOpen}
						<div class="rounded-lg bg-muted/30 p-6 text-center">
							<div
								class="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted"
							>
								<svg
									xmlns="http://www.w3.org/2000/svg"
									class="h-5 w-5 text-muted-foreground"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
									stroke-width="1.5"
								>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z"
									/>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z"
									/>
								</svg>
							</div>
							<div class="text-base font-semibold">No locations yet</div>
							<p class="mt-1 text-sm text-muted-foreground">
								Add a ship-to or billing address to use on orders.
							</p>
						</div>
					{:else if locations.length > 0}
						<ul class="divide-y">
							{#each locations as loc (loc.id)}
								<li class="group flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
									<div class="min-w-0 flex-1">
										{#if loc.address_line1 || loc.city || loc.state || loc.zip}
											<div class="flex flex-wrap items-center gap-2 text-base">
												<span>
													{#if loc.address_line1}{loc.address_line1}{/if}
													{#if loc.address_line2}
														· {loc.address_line2}{/if}
													{#if loc.address_line1 && (loc.city || loc.state || loc.zip)}
														·
													{/if}
													{[loc.city, loc.state].filter(Boolean).join(', ')}
													{loc.zip ?? ''}
												</span>
												{#if loc.is_default}
													<Badge variant="secondary">Default</Badge>
												{/if}
											</div>
										{/if}
										{#if loc.contact_first_name || loc.contact_last_name || loc.contact_email || loc.phone}
											<div class="mt-0.5 text-sm text-muted-foreground">
												{[loc.contact_first_name, loc.contact_last_name]
													.filter(Boolean)
													.join(' ') || ''}
												{#if (loc.contact_first_name || loc.contact_last_name) && (loc.contact_email || loc.phone)}
													·
												{/if}
												{loc.contact_email ?? ''}
												{#if loc.contact_email && loc.phone}·{/if}
												{loc.phone ?? ''}
											</div>
										{/if}
										{#if loc.notes}
											<div class="mt-1 text-sm whitespace-pre-wrap">{loc.notes}</div>
										{/if}
									</div>
									{#if canEdit}
										<div
											class="flex shrink-0 items-center gap-2 opacity-0 transition-opacity group-hover:opacity-100"
										>
											{#if !loc.is_default}
												<form method="POST" action="?/setDefault" use:enhance class="inline">
													<input type="hidden" name="id" value={loc.id} />
													<Button type="submit" variant="outline" size="sm">Set default</Button>
												</form>
											{/if}
											<Button
												type="button"
												variant="outline"
												size="sm"
												onclick={() => openEditLocation(loc)}
											>
												Edit
											</Button>
											{#if !loc.is_default}
												<form
													method="POST"
													action="?/deleteLocation"
													use:enhance={() =>
														async ({ result, update }) => {
															if (result.type === 'failure') {
																locationError =
																	(result.data as { message?: string })?.message ?? 'Delete failed';
															}
															await update({ reset: false });
														}}
													onsubmit={(e) => {
														if (!confirm(`Delete location "${loc.label}"?`)) e.preventDefault();
													}}
													class="inline"
												>
													<input type="hidden" name="id" value={loc.id} />
													<Button type="submit" variant="outline" size="sm">Delete</Button>
												</form>
											{/if}
										</div>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</CardContent>
			</Card>

			<!-- Notes: shared with everyone who can open this account (SCO-228) -->
			<div id="account-notes">
				<Card>
					<CardHeader>
						<CardTitle class="text-base">Notes</CardTitle>
					</CardHeader>
					<CardContent>
						{#if canEdit}
							<form method="POST" action="?/addNote" use:noteEnhance class="mb-4 space-y-2">
								<textarea
									id="account-note-body"
									name="body"
									rows="3"
									aria-label="Note"
									placeholder="Add a note about this account"
									bind:value={$noteData.body}
									class="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
								></textarea>
								{#if $noteErrors.body}
									<p class="text-sm text-destructive">{$noteErrors.body[0]}</p>
								{/if}
								<div class="flex justify-end">
									<Button type="submit" size="sm" disabled={$noteSubmitting}>Add note</Button>
								</div>
							</form>
						{/if}

						{#if notes.length === 0}
							<div class="py-8 text-center">
								<div
									class="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-muted"
								>
									<svg
										viewBox="0 0 24 24"
										fill="currentColor"
										xmlns="http://www.w3.org/2000/svg"
										class="h-7 w-7 text-muted-foreground"
										><path
											d="M21 15L15 20.996L4.00221 21C3.4487 21 3 20.5551 3 20.0066V3.9934C3 3.44476 3.44495 3 3.9934 3H20.0066C20.5552 3 21 3.45576 21 4.00247V15ZM19 5H5V19H13V14C13 13.4872 13.386 13.0645 13.8834 13.0067L14 13L19 12.999V5ZM18.171 14.999L15 15V18.169L18.171 14.999Z"
										/></svg
									>
								</div>
								<p class="mt-3 text-sm font-medium">No notes yet</p>
								<p class="mt-1 text-sm text-muted-foreground">
									Visit notes, buyer preferences, follow-ups. Anyone with access to this account can
									read them.
								</p>
							</div>
						{:else}
							<div class="space-y-1">
								{#each notes as note (note.id)}
									<div class="rounded-lg px-3 py-2.5">
										<div class="flex items-center gap-2">
											<span class="text-sm font-medium">
												{note.authorName ?? note.sourceOrgName}
											</span>
											{#if note.fromOtherOrg && note.sourceOrgName && note.authorName}
												<Badge variant="outline">{note.sourceOrgName}</Badge>
											{/if}
											<span class="text-sm text-muted-foreground">
												{new Date(note.createdAt).toLocaleDateString('en-US', {
													month: 'short',
													day: 'numeric'
												})}
											</span>
											{#if note.authorId === data.user?.id}
												<form
													method="POST"
													action="?/deleteNote"
													class="ml-auto inline-flex"
													use:enhance={() => {
														deletingNoteId = note.id;
														return async ({ result, update }) => {
															if (result.type === 'success') {
																toast.success('Note deleted');
																// A blank-submit error on the add form is stale once
																// the list changes under it.
																noteErrors.set({});
															} else {
																toast.error('Could not delete the note. Try again.');
															}
															await update();
															deletingNoteId = null;
														};
													}}
												>
													<input type="hidden" name="id" value={note.id} />
													<button
														type="submit"
														aria-label="Delete note"
														disabled={deletingNoteId === note.id}
														class="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-destructive"
													>
														<svg
															class="h-4 w-4"
															viewBox="0 0 24 24"
															fill="currentColor"
															xmlns="http://www.w3.org/2000/svg"
															><path
																d="M11.9997 10.5865L16.9495 5.63672L18.3637 7.05093L13.4139 12.0007L18.3637 16.9504L16.9495 18.3646L11.9997 13.4149L7.04996 18.3646L5.63574 16.9504L10.5855 12.0007L5.63574 7.05093L7.04996 5.63672L11.9997 10.5865Z"
															/></svg
														>
													</button>
												</form>
											{/if}
										</div>
										<p class="mt-1 text-sm whitespace-pre-wrap">{note.body}</p>
									</div>
								{/each}
							</div>
						{/if}
					</CardContent>
				</Card>
			</div>

			<!-- Buyer Portal Access — any non-guest user (incl. sales reps) can invite / manage buyers. -->
			{#if canEdit}
				<Card>
					<CardHeader>
						<div class="flex items-center justify-between">
							<CardTitle class="text-base">Buyer Portal</CardTitle>
							<button
								class="inline-flex cursor-pointer items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
								onclick={() => (showInviteDialog = !showInviteDialog)}
							>
								{#if showInviteDialog}
									Cancel
								{:else}
									<svg
										xmlns="http://www.w3.org/2000/svg"
										class="h-4 w-4 -translate-y-0.5 -rotate-45"
										fill="none"
										viewBox="0 0 24 24"
										stroke="currentColor"
										stroke-width="2"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.27 20.876L5.999 12zm0 0h7.5"
										/>
									</svg>
									Invite Buyer
								{/if}
							</button>
						</div>
					</CardHeader>
					<CardContent>
						{#if showInviteDialog}
							<div class="mb-4 space-y-3 rounded-lg border bg-muted/30 p-4">
								{#if inviteError}
									<div class="rounded-md bg-destructive/10 p-2 text-xs text-destructive">
										{inviteError}
									</div>
								{/if}
								{#if inviteSuccess}
									<div class="rounded-md bg-emerald-50 p-2 text-xs break-all text-emerald-700">
										{inviteSuccess}
									</div>
								{/if}
								<div class="space-y-1.5">
									<Label for="buyer-email">Email</Label>
									<Input
										id="buyer-email"
										type="email"
										placeholder="buyer@store.com"
										bind:value={inviteEmail}
									/>
								</div>
								{#if !isBrandOrg && data.allBrands.length > 0}
									<div class="space-y-1.5">
										<Label>Brand Access</Label>
										<div class="flex flex-wrap gap-1.5">
											{#each data.allBrands as brand (brand.id)}
												<button
													class="rounded-full border px-2.5 py-1 text-xs transition-colors {inviteBrandIds.includes(
														brand.id
													)
														? 'border-primary bg-primary text-primary-foreground'
														: 'hover:bg-ghost'}"
													onclick={() => toggleBrandId(brand.id)}
												>
													{brand.name}
												</button>
											{/each}
										</div>
									</div>
								{/if}
								<Button
									size="sm"
									onclick={sendBuyerInvite}
									loading={inviteLoading}
									disabled={!inviteEmail}
								>
									Send Invite
								</Button>
							</div>
						{/if}

						{#if data.buyerUsers.length > 0}
							<div class="space-y-2">
								{#each data.buyerUsers as bu (bu.id)}
									<div class="flex items-center justify-between rounded-lg border px-3 py-2.5">
										<div>
											<p class="text-sm font-medium">{bu.profiles?.display_name ?? 'Unknown'}</p>
											<p class="text-xs text-muted-foreground capitalize">{bu.role}</p>
										</div>
										<button
											class="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
											onclick={() => removeBuyerUser(bu.id)}
											title="Remove buyer access"
										>
											<svg
												xmlns="http://www.w3.org/2000/svg"
												class="h-4 w-4"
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
						{:else if !showInviteDialog}
							<p class="text-sm text-muted-foreground">
								No buyer users yet. Invite a buyer to give them portal access.
							</p>
						{/if}

						{#if data.buyerInvitations.length > 0}
							<div class="mt-3 space-y-1.5">
								<p class="text-xs font-medium text-muted-foreground">Pending Invitations</p>
								{#each data.buyerInvitations as inv (inv.id)}
									<div
										class="flex items-center justify-between rounded-lg border border-dashed px-3 py-2"
									>
										<span class="text-xs text-muted-foreground">{inv.email}</span>
										<div class="flex items-center gap-2">
											<button
												class="text-xs text-muted-foreground transition-colors hover:text-foreground"
												onclick={() => copyInviteLink(inv.token, inv.id)}
											>
												{copiedInviteId === inv.id ? 'Copied!' : 'Copy Link'}
											</button>
											<Badge class="bg-amber-500/10 text-amber-500">Pending</Badge>
										</div>
									</div>
								{/each}
							</div>
						{/if}

						{#if !isBrandOrg && data.buyerBrandAccess.length > 0}
							<div class="mt-3 space-y-1.5">
								<p class="text-xs font-medium text-muted-foreground">Brand Access</p>
								<div class="flex flex-wrap gap-1.5">
									{#each data.buyerBrandAccess as ba (ba.id)}
										<Badge>{ba.brands?.name ?? 'Unknown'}</Badge>
									{/each}
								</div>
							</div>
						{/if}
					</CardContent>
				</Card>
			{/if}
		</div>

		<!-- Right sidebar: Health Score + Brands -->
		<div class="space-y-6">
			<!-- Health Score -->
			{#if health}
				<Card>
					<CardContent class="pt-5 pb-5">
						<div class="flex items-center gap-3">
							<div
								class="flex h-12 w-12 items-center justify-center rounded-none {healthBadgeColors[
									health.label
								]}"
							>
								<span class="text-lg font-bold">{health.score}</span>
							</div>
							<div>
								<p class="text-sm font-medium capitalize {healthColors[health.label]}">
									{health.label === 'at_risk' ? 'At Risk' : health.label}
								</p>
								<p class="text-sm text-muted-foreground">Account Health Score</p>
							</div>
						</div>
						<div class="mt-4 grid grid-cols-2 gap-3">
							<div class="rounded-lg bg-muted/50 px-3 py-2">
								<p class="text-sm text-muted-foreground">YTD Orders</p>
								<p class="mt-0.5 text-lg font-semibold">{health.ytdOrders}</p>
								<p class="mt-0.5 text-sm text-muted-foreground/70">
									{health.totalOrders} total order{health.totalOrders === 1 ? '' : 's'}
								</p>
							</div>
							<div class="rounded-lg bg-muted/50 px-3 py-2">
								<p class="text-sm text-muted-foreground">YTD Revenue</p>
								<p class="mt-0.5 text-lg font-semibold">{fmt(health.ytdRevenue)}</p>
								<p class="mt-0.5 text-sm text-muted-foreground/70">
									{fmtCompact(health.lifetimeRevenue)} lifetime
								</p>
							</div>
						</div>
						{#if health.yoyGrowth !== null}
							<div class="mt-3 text-center">
								<span
									class="text-sm font-medium {health.yoyGrowth >= 0
										? 'text-emerald-600'
										: 'text-red-600'}"
									>{health.yoyGrowth >= 0 ? '+' : ''}{Math.round(health.yoyGrowth)}% YoY Growth</span
								>
							</div>
						{/if}
						{#if health.signals.length > 0}
							<div class="mt-3 flex flex-wrap gap-2">
								{#each health.signals as signal (signal)}
									<span class="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
										>{signal}</span
									>
								{/each}
							</div>
						{/if}
					</CardContent>
				</Card>
			{/if}

			<!-- Brands — rep-org only; for brand orgs every account is implicitly their brand. -->
			{#if !isBrandOrg}
				<Card>
					<CardHeader>
						<CardTitle class="text-base">Brands</CardTitle>
					</CardHeader>
					<CardContent>
						{#if brandSummaries.length === 0}
							<p class="text-sm text-muted-foreground">
								No orders yet. Brands will appear here once orders are created.
							</p>
						{:else}
							<div class="space-y-2">
								{#each brandSummaries as brand (brand.id)}
									<a
										href={resolve(`/brands/${brand.id}`)}
										class="flex items-center justify-between rounded-lg border px-4 py-3 transition-colors hover:bg-muted/50"
									>
										<span class="text-sm font-medium">{brand.name}</span>
										<div class="text-right">
											<p class="text-sm font-medium">{fmt(brand.totalSales)}</p>
											<p class="text-xs text-muted-foreground">
												{brand.orderCount}
												{brand.orderCount === 1 ? 'order' : 'orders'}
											</p>
										</div>
									</a>
								{/each}
							</div>
						{/if}
					</CardContent>
				</Card>
			{/if}
		</div>
	</div>

	<!-- Activity Timeline -->
	<Card>
		<CardHeader>
			<CardTitle class="text-base">Activity</CardTitle>
		</CardHeader>
		<CardContent>
			{#if activity.length === 0}
				<div class="py-8 text-center">
					<div class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-muted">
						<svg
							xmlns="http://www.w3.org/2000/svg"
							class="h-6 w-6 text-muted-foreground"
							fill="none"
							viewBox="0 0 24 24"
							stroke="currentColor"
							stroke-width="1.5"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
							/>
						</svg>
					</div>
					<p class="mt-3 text-sm font-medium">No activity yet</p>
					<p class="mt-1 text-sm text-muted-foreground">
						Orders, appointments, and emails will appear here
					</p>
				</div>
			{:else}
				<div class="space-y-1">
					{#each activity as item (`${item.type}-${item.id}`)}
						{@const iconPath = activityIcons[item.type] ?? activityIcons.order}
						{@const colorClass = activityColors[item.type] ?? 'bg-muted text-muted-foreground'}
						<a
							href={item.type === 'order'
								? resolve(`/orders/${item.id}`)
								: item.type === 'appointment'
									? resolve(`/appointments`)
									: item.type === 'note'
										? '#account-notes'
										: '#'}
							class="flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-muted/50"
						>
							<div
								class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full {colorClass}"
							>
								{#if item.type === 'note'}
									<svg
										viewBox="0 0 24 24"
										fill="currentColor"
										xmlns="http://www.w3.org/2000/svg"
										class="h-4 w-4"
										><path
											d="M21 15L15 20.996L4.00221 21C3.4487 21 3 20.5551 3 20.0066V3.9934C3 3.44476 3.44495 3 3.9934 3H20.0066C20.5552 3 21 3.45576 21 4.00247V15ZM19 5H5V19H13V14C13 13.4872 13.386 13.0645 13.8834 13.0067L14 13L19 12.999V5ZM18.171 14.999L15 15V18.169L18.171 14.999Z"
										/></svg
									>
								{:else}
									<svg
										xmlns="http://www.w3.org/2000/svg"
										class="h-4 w-4"
										fill="none"
										viewBox="0 0 24 24"
										stroke="currentColor"
										stroke-width="2"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={iconPath} />
									</svg>
								{/if}
							</div>
							<div class="min-w-0 flex-1">
								<p class="text-sm font-medium">{item.title}</p>
								{#if item.subtitle}
									<p class="text-sm text-muted-foreground">{item.subtitle}</p>
								{/if}
							</div>
							<div class="shrink-0 text-right">
								<p class="text-sm text-muted-foreground">
									{new Date(item.date).toLocaleDateString('en-US', {
										month: 'short',
										day: 'numeric'
									})}
								</p>
								{#if item.status}
									<p class="text-sm text-muted-foreground capitalize">{item.status}</p>
								{/if}
							</div>
						</a>
					{/each}
				</div>
			{/if}
		</CardContent>
	</Card>
</div>
