import { describe, it, expect, vi, beforeEach } from 'vitest';

const accountsMaybeSingle = vi.fn();
const linksMaybeSingle = vi.fn();
const connsMaybeSingle = vi.fn();

const accountsChain = {
	select: vi.fn(() => accountsChain),
	eq: vi.fn(() => accountsChain),
	maybeSingle: accountsMaybeSingle
};
const linksChain = {
	select: vi.fn(() => linksChain),
	eq: vi.fn(() => linksChain),
	in: vi.fn(() => linksChain),
	maybeSingle: linksMaybeSingle
};
const connsChain = {
	select: vi.fn(() => connsChain),
	eq: vi.fn(() => connsChain),
	or: vi.fn(() => connsChain),
	maybeSingle: connsMaybeSingle
};

const mockFrom = vi.fn((table: string) => {
	if (table === 'accounts') return accountsChain;
	if (table === 'federated_account_links') return linksChain;
	return connsChain;
});

vi.mock('$lib/server/supabase', () => ({ supabaseAdmin: { from: mockFrom } }));

const { resolveAccountAccess } = await import('./account-access');

const OWN_ORG = 'org-own';
const OTHER_ORG = 'org-other';

beforeEach(() => {
	vi.clearAllMocks();
	accountsMaybeSingle.mockResolvedValue({ data: { id: 'acct-1', organization_id: OTHER_ORG } });
	linksMaybeSingle.mockResolvedValue({ data: null });
	connsMaybeSingle.mockResolvedValue({ data: null });
});

describe('resolveAccountAccess', () => {
	it('grants own-org access without federation lookups', async () => {
		accountsMaybeSingle.mockResolvedValue({ data: { id: 'acct-1', organization_id: OWN_ORG } });
		const access = await resolveAccountAccess('acct-1', [OWN_ORG], 'rep');
		expect(access).toEqual({ accountId: 'acct-1', accountOrgId: OWN_ORG, isOwnOrg: true });
		expect(mockFrom).not.toHaveBeenCalledWith('federated_account_links');
		expect(mockFrom).not.toHaveBeenCalledWith('org_connections');
	});

	it('grants a brand org access to a linked rep account', async () => {
		linksMaybeSingle.mockResolvedValue({ data: { id: 'link-1' } });
		const access = await resolveAccountAccess('acct-1', [OWN_ORG], 'brand');
		expect(access).toEqual({ accountId: 'acct-1', accountOrgId: OTHER_ORG, isOwnOrg: false });
		expect(linksChain.in).toHaveBeenCalledWith('target_org_id', [OWN_ORG]);
	});

	it('denies a brand org when no link exists', async () => {
		expect(await resolveAccountAccess('acct-1', [OWN_ORG], 'brand')).toBeNull();
	});

	it('grants a rep org access through an active connection', async () => {
		connsMaybeSingle.mockResolvedValue({ data: { id: 'conn-1' } });
		const access = await resolveAccountAccess('acct-1', [OWN_ORG], 'rep');
		expect(access).toEqual({ accountId: 'acct-1', accountOrgId: OTHER_ORG, isOwnOrg: false });
		expect(connsChain.eq).toHaveBeenCalledWith('status', 'active');
		expect(connsChain.or).toHaveBeenCalledWith(
			`and(rep_org_id.eq.${OWN_ORG},brand_org_id.eq.${OTHER_ORG}),and(brand_org_id.eq.${OWN_ORG},rep_org_id.eq.${OTHER_ORG})`
		);
	});

	it('denies a rep org when no active connection exists', async () => {
		expect(await resolveAccountAccess('acct-1', [OWN_ORG], 'rep')).toBeNull();
	});

	it('returns null when the account does not exist', async () => {
		accountsMaybeSingle.mockResolvedValue({ data: null });
		expect(await resolveAccountAccess('missing', [OWN_ORG], 'rep')).toBeNull();
	});

	it('returns null without querying when ownOrgIds is empty', async () => {
		expect(await resolveAccountAccess('acct-1', [], 'rep')).toBeNull();
		expect(mockFrom).not.toHaveBeenCalled();
	});
});
