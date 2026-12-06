import { z } from "zod";

export const DEFAULT_MAX_CHARS = 12000;
export const DEFAULT_BACKLINK_LIMIT = 20;

export const vaultReadParamsSchema = z
	.object({
		filename: z
			.string()
			.trim()
			.min(1)
			.describe(
				"Vault-relative path or note filename to read (e.g. a path returned by vault_search)",
			),
		maxChars: z
			.number()
			.int()
			.min(100)
			.max(100000)
			.optional()
			.describe(
				`Maximum number of body characters to return (default: ${DEFAULT_MAX_CHARS})`,
			),
		offset: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe(
				"Character offset in the note body to start reading from (default: 0)",
			),
	})
	.strict();

export type VaultReadParams = z.infer<typeof vaultReadParamsSchema>;

export const vaultReadBacklinkSchema = z.object({
	path: z.string(),
	title: z.string(),
});

export const vaultReadResponseSchema = z.object({
	path: z.string(),
	frontmatter: z.record(z.unknown()),
	content: z.string(),
	totalChars: z.number(),
	truncated: z.boolean(),
	nextOffset: z.number().optional(),
	hint: z.string().optional(),
	backlinks: z.array(vaultReadBacklinkSchema),
	backlinksTotal: z.number(),
});

export type VaultReadResponse = z.infer<typeof vaultReadResponseSchema>;
