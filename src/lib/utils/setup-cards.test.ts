import { describe, expect, it } from 'vitest';
import { buildSetupCards, canSeeSetupCards } from './setup-cards';

describe('buildSetupCards', () => {
	it('shows a card only for what is still missing', () => {
		const cards = buildSetupCards({ members: 0, accounts: 0, products: 12 });
		expect(cards.map((c) => c.key)).toEqual(['members', 'accounts']);
		expect(cards[0]).toEqual({ key: 'members', label: 'Members added', note: 'Invite your team' });
		expect(cards[1].note).toBe('Add stores you sell');
	});

	it('shows only the catalog card when it is the one thing missing', () => {
		const cards = buildSetupCards({ members: 1, accounts: 1, products: 0 });
		expect(cards).toEqual([{ key: 'products', label: 'Products added', note: 'Add your catalog' }]);
	});

	it('never shows products for a rep org', () => {
		const cards = buildSetupCards({ members: 0, accounts: 0, products: null });
		expect(cards.map((c) => c.key)).toEqual(['members', 'accounts']);
	});

	it('shows nothing once everything is added', () => {
		expect(buildSetupCards({ members: 1, accounts: 4, products: 1 })).toEqual([]);
	});
});

describe('canSeeSetupCards', () => {
	it.each(['admin', 'owner'])('shows the cards to %s', (role) => {
		expect(canSeeSetupCards(role)).toBe(true);
	});

	it.each(['member', 'sales', 'guest', null, undefined])('hides them from %s', (role) => {
		expect(canSeeSetupCards(role)).toBe(false);
	});
});
