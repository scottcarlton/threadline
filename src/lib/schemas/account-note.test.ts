import { describe, it, expect } from 'vitest';
import { accountNoteSchema } from './account-note';

describe('accountNoteSchema', () => {
	it('rejects a whitespace-only body', () => {
		const r = accountNoteSchema.safeParse({ body: '   ' });
		expect(r.success).toBe(false);
		if (!r.success) expect(r.error.issues[0].message).toBe('Write a note first');
	});
	it('rejects a body over 5000 characters', () => {
		const r = accountNoteSchema.safeParse({ body: 'a'.repeat(5001) });
		expect(r.success).toBe(false);
		if (!r.success) expect(r.error.issues[0].message).toBe('Keep notes under 5,000 characters');
	});
	it('accepts exactly 5000 characters', () => {
		expect(accountNoteSchema.safeParse({ body: 'a'.repeat(5000) }).success).toBe(true);
	});
	it('trims the body', () => {
		const r = accountNoteSchema.safeParse({ body: '  hi  ' });
		expect(r.success && r.data.body).toBe('hi');
	});
});
