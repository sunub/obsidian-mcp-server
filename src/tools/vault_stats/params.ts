import { z } from "zod";

export const vaultStatsParamsSchema = z.object({}).strict().default({});

export type VaultStatsParams = z.infer<typeof vaultStatsParamsSchema>;

export const vaultStatsResponseSchema = z.object({
	totalFiles: z.number(),
	isInitialized: z.boolean(),
	vaultPath: z.string(),
	ragStatus: z.object({
		isIndexing: z.boolean(),
		processed: z.number(),
		total: z.number(),
		progress: z.number(),
	}),
	localModels: z.object({
		embedderReady: z.boolean(),
	}),
	setupCommand: z.string().optional(),
});

export type VaultStatsResponse = z.infer<typeof vaultStatsResponseSchema>;
