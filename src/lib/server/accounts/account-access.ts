import { supabaseAdmin } from '$lib/server/supabase.js';
import type { OrgType } from '$lib/types/database';

export type AccountAccess = {
	accountId: string;
	accountOrgId: string;
	isOwnOrg: boolean;
	/**
	 * The viewer's own org that grants the access: the owning org for own-org
	 * access, the link's target org for brand-side federation, or the viewer's
	 * side of the matching active connection for rep-side access. Writes made
	 * on the viewer's behalf (e.g. a note's source org) are stamped with this.
	 */
	viaOrgId: string;
};

/**
 * Load the account via admin, then enforce visibility in app code: the
 * account's org must be in the viewer's own-org set OR reachable through a
 * federation link / active connection from any of those orgs.
 *
 * Returns null for not-found and not-allowed alike, and for an empty
 * ownOrgIds (deny, never widen).
 */
export async function resolveAccountAccess(
	accountId: string,
	ownOrgIds: string[],
	orgType: OrgType
): Promise<AccountAccess | null> {
	if (ownOrgIds.length === 0) return null;

	const { data: preAccount } = await supabaseAdmin
		.from('accounts')
		.select('id, organization_id')
		.eq('id', accountId)
		.maybeSingle();

	if (!preAccount) return null;

	const base = { accountId: preAccount.id, accountOrgId: preAccount.organization_id };

	if (ownOrgIds.includes(preAccount.organization_id)) {
		return { ...base, isOwnOrg: true, viaOrgId: preAccount.organization_id };
	}

	let viaOrgId: string;

	const isBrandOrg = orgType === 'brand';
	if (isBrandOrg) {
		// Brand orgs only see rep accounts explicitly linked via federated_account_links
		const { data: link } = await supabaseAdmin
			.from('federated_account_links')
			.select('id, target_org_id')
			.eq('account_id', preAccount.id)
			.in('target_org_id', ownOrgIds)
			.maybeSingle();
		if (!link) return null;
		viaOrgId = link.target_org_id;
	} else {
		// Rep orgs see all accounts from connected brand orgs (implicit)
		const orFilter = ownOrgIds
			.flatMap((id) => [
				`and(rep_org_id.eq.${id},brand_org_id.eq.${preAccount.organization_id})`,
				`and(brand_org_id.eq.${id},rep_org_id.eq.${preAccount.organization_id})`
			])
			.join(',');
		const { data: conn } = await supabaseAdmin
			.from('org_connections')
			.select('id, rep_org_id, brand_org_id')
			.eq('status', 'active')
			.or(orFilter)
			.maybeSingle();
		if (!conn) return null;
		viaOrgId = ownOrgIds.includes(conn.rep_org_id) ? conn.rep_org_id : conn.brand_org_id;
	}

	return { ...base, isOwnOrg: false, viaOrgId };
}
