/**
 * The setup cards on the Insights setup screen (SCO-227), in the style of the
 * onboarding preflight rail. Only what is still missing gets a card: each one
 * shows the zero, a label, and a note. SetupProgress links each to where
 * you add it.
 */

export type SetupCounts = {
	/** Members other than the viewer. */
	members: number;
	accounts: number;
	/** Null for rep orgs, which carry connected brands' catalogs, not their own. */
	products: number | null;
};

export type SetupCard = {
	key: 'members' | 'accounts' | 'products';
	label: string;
	note: string;
};

const CARDS: SetupCard[] = [
	{ key: 'members', label: 'Members added', note: 'Invite your team' },
	{ key: 'accounts', label: 'Accounts added', note: 'Add stores you sell' },
	{ key: 'products', label: 'Products added', note: 'Add your catalog' }
];

/** Cards for whatever is still at zero; empty once everything is added. */
export function buildSetupCards(counts: SetupCounts): SetupCard[] {
	return CARDS.filter((c) => counts[c.key] === 0);
}

/** Only admins and owners can invite and import, so only they see the cards. */
export function canSeeSetupCards(role: string | null | undefined): boolean {
	return role === 'admin' || role === 'owner';
}
