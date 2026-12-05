/**
 * SCO-228: account_notes is a shared, running log of notes on an account.
 *
 * Read follows the org side of the account's visibility: the owning org, a
 * rep org with an active connection to the owning brand org, and a brand org
 * the account is federated to via federated_account_links. Buyers can read the
 * account but never its notes, because no arm grants through account_users.
 * An org member who is also a buyer somewhere keeps reading notes as a member.
 *
 * Write is non-guest only, with author_id pinned to the caller and
 * source_org_id pinned to an org the caller belongs to that can see the
 * account. organization_id is set by a trigger from the account. Authors can
 * delete their own notes. Nobody can edit one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { adminClient } from './setup/clients.js';
import { RLS_IDS } from './setup/ids.js';
import { loadPersonaIds, PERSONA_IDS, personaClient } from './setup/fixture.js';
import {
	expectDeleteAllowed,
	expectDeleteDenied,
	expectHidden,
	expectInsertAllowed,
	expectInsertDenied,
	expectUpdateDenied,
	expectVisible
} from './setup/assert.js';

const noteOnBrandA = randomUUID();
const noteOnRepA = randomUUID();
const noteByRepASales = randomUUID();

const FIXTURE_ACCOUNTS = [RLS_IDS.accountBrandA, RLS_IDS.accountRepA, RLS_IDS.accountBrandB];

beforeAll(async () => {
	await loadPersonaIds();
	const { error } = await adminClient()
		.from('account_notes')
		.insert([
			{
				id: noteOnBrandA,
				account_id: RLS_IDS.accountBrandA,
				source_org_id: RLS_IDS.orgBrandA,
				author_id: PERSONA_IDS.brandAAdmin,
				body: 'Prefers Feb ship'
			},
			{
				id: noteOnRepA,
				account_id: RLS_IDS.accountRepA,
				source_org_id: RLS_IDS.orgRepA,
				author_id: PERSONA_IDS.repAAdmin,
				body: 'Buyer is out until March'
			},
			{
				id: noteByRepASales,
				account_id: RLS_IDS.accountBrandA,
				source_org_id: RLS_IDS.orgRepA,
				author_id: PERSONA_IDS.repASales,
				body: 'Asked for the spring line sheet'
			}
		]);
	if (error) throw new Error(`account_notes seed failed: ${error.message}`);
});

afterAll(async () => {
	await adminClient().from('account_notes').delete().in('account_id', FIXTURE_ACCOUNTS);
});

describe('account_notes: read', () => {
	it('the owning brand org sees notes on its account', async () => {
		await expectVisible(await personaClient('brandAAdmin'), 'account_notes', noteOnBrandA);
	});

	it('a rep org with an active connection sees notes on the brand account', async () => {
		await expectVisible(await personaClient('repAAdmin'), 'account_notes', noteOnBrandA);
	});

	it('a rep org without an active connection does not', async () => {
		await expectHidden(await personaClient('repBAdmin'), 'account_notes', noteOnBrandA);
	});

	it('the brand org sees notes on a rep account federated to it', async () => {
		await expectVisible(await personaClient('brandAAdmin'), 'account_notes', noteOnRepA);
	});

	it('an unrelated brand org does not see notes on that rep account', async () => {
		await expectHidden(await personaClient('brandBAdmin'), 'account_notes', noteOnRepA);
	});

	// The buyer persona reaches accountBrandA only through account_users and
	// has no organization_members row. This guards that no read arm grants
	// through account_users or get_buyer_account_ids().
	it('a buyer on the account sees no notes, since no arm grants via account_users', async () => {
		const buyer = await personaClient('buyer');
		await expectHidden(buyer, 'account_notes', noteOnBrandA);
		await expectHidden(buyer, 'account_notes', noteByRepASales);
	});

	describe('an org member who is also a buyer', () => {
		// brandAMember belongs to orgBrandA. Making them a buyer on another
		// org's account means is_buyer_user() is true for them, which must not
		// cost them the notes they read as a member.
		beforeAll(async () => {
			const { error } = await adminClient().from('account_users').insert({
				account_id: RLS_IDS.accountBrandB,
				profile_id: PERSONA_IDS.brandAMember,
				role: 'buyer_admin',
				accepted_at: new Date().toISOString()
			});
			if (error) throw new Error(`account_users seed failed: ${error.message}`);
		});

		afterAll(async () => {
			await adminClient()
				.from('account_users')
				.delete()
				.eq('account_id', RLS_IDS.accountBrandB)
				.eq('profile_id', PERSONA_IDS.brandAMember!);
		});

		it('still reads notes on their own org account', async () => {
			await expectVisible(await personaClient('brandAMember'), 'account_notes', noteOnBrandA);
		});
	});
});

describe('account_notes: insert', () => {
	it('connected rep sales can add a note to the brand account', async () => {
		const id = await expectInsertAllowed(await personaClient('repASales'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repASales,
			body: 'Wants net 30'
		});
		const { data } = await adminClient()
			.from('account_notes')
			.select('organization_id')
			.eq('id', id)
			.single();
		expect(data?.organization_id).toBe(RLS_IDS.orgBrandA);
	});

	it('organization_id comes from the account, never the caller', async () => {
		const id = await expectInsertAllowed(await personaClient('repASales'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			organization_id: RLS_IDS.orgRepA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repASales,
			body: 'Tried to set my own org'
		});
		const { data } = await adminClient()
			.from('account_notes')
			.select('organization_id')
			.eq('id', id)
			.single();
		expect(data?.organization_id).toBe(RLS_IDS.orgBrandA);
	});

	it('the brand org can add a note to a rep account federated to it', async () => {
		await expectInsertAllowed(await personaClient('brandAAdmin'), 'account_notes', {
			account_id: RLS_IDS.accountRepA,
			source_org_id: RLS_IDS.orgBrandA,
			author_id: PERSONA_IDS.brandAAdmin,
			body: 'Confirmed the shipping address'
		});
	});

	it('a rep guest cannot add a note', async () => {
		await expectInsertDenied(await personaClient('repAGuest'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repAGuest,
			body: 'Guest note'
		});
	});

	it('a brand guest cannot add a note', async () => {
		await expectInsertDenied(await personaClient('brandAGuest'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgBrandA,
			author_id: PERSONA_IDS.brandAGuest,
			body: 'Guest note'
		});
	});

	it('a rep org with only a pending connection cannot add a note', async () => {
		await expectInsertDenied(await personaClient('repBAdmin'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepB,
			author_id: PERSONA_IDS.repBAdmin,
			body: 'Not connected yet'
		});
	});

	it('an unrelated brand org cannot add a note to a rep account', async () => {
		await expectInsertDenied(await personaClient('brandBAdmin'), 'account_notes', {
			account_id: RLS_IDS.accountRepA,
			source_org_id: RLS_IDS.orgBrandB,
			author_id: PERSONA_IDS.brandBAdmin,
			body: 'Not federated'
		});
	});

	it('cannot write a note as another author', async () => {
		await expectInsertDenied(await personaClient('repASales'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repAAdmin,
			body: 'Signed as my admin'
		});
	});

	it('cannot claim an org the caller does not belong to as the source', async () => {
		await expectInsertDenied(await personaClient('repAAdmin'), 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgBrandA,
			author_id: PERSONA_IDS.repAAdmin,
			body: 'Posing as the brand'
		});
	});

	it('a whitespace-only body fails the check constraint', async () => {
		const { error } = await (await personaClient('repASales')).from('account_notes').insert({
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repASales,
			body: '   \n  '
		});
		expect(error?.code).toBe('23514');
	});
});

describe('account_notes: delete and update', () => {
	it('an author can delete their own note', async () => {
		const client = await personaClient('repASales');
		const id = await expectInsertAllowed(client, 'account_notes', {
			account_id: RLS_IDS.accountBrandA,
			source_org_id: RLS_IDS.orgRepA,
			author_id: PERSONA_IDS.repASales,
			body: 'Delete me'
		});
		await expectDeleteAllowed(client, 'account_notes', id);
	});

	it('the owning brand admin cannot delete a note written by the rep', async () => {
		await expectDeleteDenied(await personaClient('brandAAdmin'), 'account_notes', noteByRepASales);
		await expectVisible(await personaClient('brandAAdmin'), 'account_notes', noteByRepASales);
	});

	it('nobody can edit a note, not even its author', async () => {
		await expectUpdateDenied(await personaClient('repASales'), 'account_notes', noteByRepASales, {
			body: 'Edited'
		});
		const { data } = await adminClient()
			.from('account_notes')
			.select('body')
			.eq('id', noteByRepASales)
			.single();
		expect(data?.body).toBe('Asked for the spring line sheet');
	});
});
