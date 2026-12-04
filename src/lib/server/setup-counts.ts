import type { SupabaseClient } from '@supabase/supabase-js';
import { logSupabaseError } from '$lib/server/log-supabase-error.js';
import type { SetupCounts } from '$lib/utils/setup-cards.js';

/**
 * Counts for the Insights setup cards (SCO-227), for the viewer's own org.
 * Reads go through the request client: an org admin or owner can read their
 * org's members, accounts and products under RLS.
 *
 * Members leave out the viewer, so a one-person org reads as 0 to add.
 * Products are counted only for brand orgs.
 */
export async function loadSetupCounts(
	supabase: SupabaseClient,
	orgId: string,
	orgType: 'brand' | 'rep'
): Promise<SetupCounts> {
	const [members, accounts, products] = await Promise.all([
		supabase
			.from('organization_members')
			.select('id', { count: 'exact', head: true })
			.eq('organization_id', orgId),
		supabase
			.from('accounts')
			.select('id', { count: 'exact', head: true })
			.eq('organization_id', orgId)
			.eq('is_active', true),
		orgType === 'brand'
			? supabase
					.from('products')
					.select('id', { count: 'exact', head: true })
					.eq('organization_id', orgId)
					.eq('is_active', true)
			: Promise.resolve(null)
	]);
	logSupabaseError('setup counts members', members.error);
	logSupabaseError('setup counts accounts', accounts.error);
	if (products) logSupabaseError('setup counts products', products.error);

	return {
		members: Math.max((members.count ?? 0) - 1, 0),
		accounts: accounts.count ?? 0,
		products: products ? (products.count ?? 0) : null
	};
}
