import { describe, expect, it, vi } from 'vitest';
import { importTeamRows } from './team-import';

const ok: typeof fetch = () => Promise.resolve(new Response('{}', { status: 200 }));

describe('importTeamRows', () => {
	it('sends one invite per valid row with a normalized role and display name', async () => {
		const fetcher = vi.fn<typeof fetch>(ok);
		const result = await importTeamRows(
			[{ first_name: ' Ana ', last_name: 'Ruiz', email: ' ana@shop.test ', role: 'Sales' }],
			fetcher
		);
		expect(result).toEqual({ success: 1, errors: [] });
		expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({
			email: 'ana@shop.test',
			role: 'sales',
			brandIds: [],
			displayName: 'Ana Ruiz'
		});
	});

	it('reports missing fields and bad roles without sending', async () => {
		const fetcher = vi.fn<typeof fetch>(ok);
		const result = await importTeamRows(
			[
				{ first_name: '', last_name: 'X', email: 'a@x.test', role: 'admin' },
				{ first_name: 'A', last_name: 'X', email: '', role: 'admin' },
				{ first_name: 'A', last_name: 'X', email: 'b@x.test', role: 'owner' }
			],
			fetcher
		);
		expect(fetcher).not.toHaveBeenCalled();
		expect(result.errors).toEqual([
			'Row 1: First Name is required',
			'Row 2: Email is required',
			'Row 3 (b@x.test): Role must be admin, member, sales, or guest'
		]);
	});

	it("passes the server's error through for a refused invite", async () => {
		const fetcher = vi.fn<typeof fetch>(() =>
			Promise.resolve(new Response(JSON.stringify({ error: 'No seats' }), { status: 402 }))
		);
		const result = await importTeamRows(
			[{ first_name: 'A', last_name: 'X', email: 'c@x.test', role: 'member' }],
			fetcher
		);
		expect(result).toEqual({ success: 0, errors: ['Row 1 (c@x.test): No seats'] });
	});
});
