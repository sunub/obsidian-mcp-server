import { searchStatusSchema } from "@shared/searchStatus.js";
import { z } from "zod";

export const DEFAULT_SEARCH_LIMIT = 10;

export const vaultSearchParamsSchema = z
	.object({
		query: z
			.string()
			.trim()
			.min(1)
			.describe(
				"Core keywords or content description to search for. Pass search terms or topic phrases, not conversational request sentences.",
			),
		limit: z
			.number()
			.int()
			.min(1)
			.max(100)
			.optional()
			.describe(
				`Maximum number of matching notes to return (default: ${DEFAULT_SEARCH_LIMIT})`,
			),
	})
	.strict();

export type VaultSearchParams = z.infer<typeof vaultSearchParamsSchema>;

export const SearchDocumentSchema = z.object({
	path: z.string(),
	title: z.string().optional(),
	tags: z.array(z.string()),
	snippet: z.string().max(200).optional(),
});

export const SearchSuccessSchema = z.object({
	query: z.string(),
	search_status: searchStatusSchema,
	found: z.number(),
	documents: z.array(SearchDocumentSchema),
	hint: z.string().optional(),
});

export type SearchDocument = z.infer<typeof SearchDocumentSchema>;
export type SearchSuccess = z.infer<typeof SearchSuccessSchema>;
