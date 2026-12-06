import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
	CallToolResult,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { localEmbedder } from "@shared/local-ai/Embedder.js";
import { createToolError } from "@shared/mcp/createToolError.js";
import { SEARCH_SETUP_COMMAND } from "@shared/searchStatus.js";
import type { VaultManagerDeps } from "@shared/vault-manager/types.js";
import type { VaultManager } from "@shared/vault-manager/VaultManager.js";
import { type VaultStatsParams, vaultStatsParamsSchema } from "./params.js";

export const name = "vault_stats";

export const annotations: ToolAnnotations = {
	title: "Vault Stats",
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
};

export const description = `
  Returns the current status of the Obsidian vault configured at VAULT_DIR_PATH,
  including vaultPath, isInitialized, totalFiles, vector indexing progress
  (ragStatus), and local embedding model readiness (localModels.embedderReady).
  When the local embedding model is missing, setupCommand is also included.
`;

export async function getVaultStats(
	vaultManager: VaultManager,
): Promise<CallToolResult> {
	await vaultManager.initialize();
	const embedderReady = await localEmbedder.checkModelPresence();
	const stats = vaultManager.getStats();
	const payload = {
		...stats,
		localModels: {
			embedderReady,
		},
		...(!embedderReady ? { setupCommand: SEARCH_SETUP_COMMAND } : {}),
	};
	return {
		isError: false,
		content: [{ type: "text", text: JSON.stringify(payload) }],
	};
}

export const execute = async (
	_params: VaultStatsParams,
	deps: VaultManagerDeps,
): Promise<CallToolResult> => {
	const vaultDirPath = deps.vaultRoot();
	if (!vaultDirPath) {
		return createToolError(
			"VAULT_DIR_PATH environment variable is not set",
			"Set VAULT_DIR_PATH to your Obsidian vault directory",
		);
	}

	let vaultManager: VaultManager;
	try {
		vaultManager = deps.getVaultManager();
	} catch (error) {
		return createToolError(
			error instanceof Error ? error.message : String(error),
		);
	}

	try {
		return await getVaultStats(vaultManager);
	} catch (error) {
		return createToolError(
			`Execution failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
};

export const register = (mcpServer: McpServer, deps: VaultManagerDeps) => {
	mcpServer.registerTool(
		name,
		{
			title: annotations.title ?? name,
			description,
			inputSchema: vaultStatsParamsSchema,
			annotations,
		},
		(params) => execute(params, deps),
	);
};
