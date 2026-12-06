import type { DocumentIndex } from "@shared/markdown/types.js";
import type { VaultManager } from "./VaultManager.js";

export type VaultManagerDeps = {
	vaultRoot: () => string;
	getVaultManager: () => VaultManager;
};

export interface EnrichedDocument extends DocumentIndex {
	content: string;
	contentHash?: string;
	stats?: {
		wordCount: number;
		lineCount: number;
		characterCount: number;
		contentLength: number;
		hasContent: boolean;
	};
	backlinks?: {
		filePath: string;
		title: string;
	}[];
}
