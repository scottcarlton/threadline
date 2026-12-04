/**
 * Team CSV import: one invitation per row through /api/invite/send.
 *
 * Moved verbatim out of /organization/members so the Insights setup cards
 * (SCO-227) run the same import. The caller refreshes its own data.
 */

export const TEAM_IMPORT_COLUMNS = [
	{ key: 'first_name', label: 'First Name', required: true },
	{ key: 'last_name', label: 'Last Name', required: true },
	{ key: 'email', label: 'Email', required: true },
	{ key: 'role', label: 'Role', required: true }
];

export async function importTeamRows(
	rows: Record<string, string>[],
	fetcher: typeof fetch = fetch
): Promise<{ success: number; errors: string[] }> {
	let success = 0;
	const errors: string[] = [];
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i];
		if (!row.first_name?.trim()) {
			errors.push(`Row ${i + 1}: First Name is required`);
			continue;
		}
		if (!row.last_name?.trim()) {
			errors.push(`Row ${i + 1}: Last Name is required`);
			continue;
		}
		if (!row.email?.trim()) {
			errors.push(`Row ${i + 1}: Email is required`);
			continue;
		}
		const role = row.role?.trim().toLowerCase() ?? '';
		if (!['admin', 'member', 'sales', 'guest'].includes(role)) {
			errors.push(`Row ${i + 1} (${row.email}): Role must be admin, member, sales, or guest`);
			continue;
		}
		const displayName = `${row.first_name.trim()} ${row.last_name.trim()}`;
		const res = await fetcher('/api/invite/send', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ email: row.email.trim(), role, brandIds: [], displayName })
		});
		if (res.ok) success++;
		else {
			const json = await res.json().catch(() => ({}));
			errors.push(`Row ${i + 1} (${row.email}): ${json.error ?? 'Failed'}`);
		}
	}
	return { success, errors };
}
