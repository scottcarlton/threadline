import { z } from 'zod';

export const accountNoteSchema = z.object({
	body: z
		.string()
		.trim()
		.min(1, 'Write a note first')
		.max(5000, 'Keep notes under 5,000 characters')
});

export type AccountNoteInput = z.infer<typeof accountNoteSchema>;
