import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
	CallToolResult,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { createToolError } from "@shared/mcp/createToolError.js";
import type { VaultManagerDeps } from "@shared/vault-manager/types.js";
import type { VaultManager } from "@shared/vault-manager/VaultManager.js";
import { type VaultSearchParams, vaultSearchParamsSchema } from "./params.js";
import { searchVaultNotes } from "./search.js";

export const name = "vault_search";

export const annotations: ToolAnnotations = {
	title: "Search Obsidian Vault",
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
};

export const description = `
  Searches Markdown (.md, .mdx) notes in the Obsidian vault using hybrid
  keyword (BM25) and semantic vector search.

  Pass core keywords or a description of the target content in query, not a
  conversational request sentence.

  Returns up to limit matching notes (default 10), best match first, each with
  its vault-relative path, title, tags, and a snippet of at most 200 characters
  when the note body matched. It does not return full note bodies: call
  vault_read with filename set to a returned path. To synthesize information
  across several notes, call vault_search first, then vault_read for each note
  you need.

  Search results include search_status. mode "keyword" means semantic search did
  not contribute, so results may miss related notes; reason says why. When
  search quality matters to the user, you can mention setup_command. indexing is
  present while the semantic index is still being built. reason "low_confidence"
  means no keyword matched and semantic similarity was weak: check that the
  results are relevant before answering from them, and do not treat them as proof
  that the vault covers the topic.
`;

export const execute = async (
	params: VaultSearchParams,
	deps: VaultManagerDeps,
): Promise<CallToolResult> => {
	const vaultDirPath = deps.vaultRoot();
	if (!vaultDirPath) {
		return createToolError(
			"VAULT_DIR_PATH environment variable is not set",
			"Set VAULT_DIR_PATH to your Obsidian vault directory",
		);
	}

	if (!params.query?.trim()) {
		return createToolError(
			"query parameter is required",
			'Provide core keywords or a content description, e.g. { query: "project deadline" }',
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
		return await searchVaultNotes(vaultManager, params);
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
			inputSchema: vaultSearchParamsSchema,
			annotations,
		},
		(params) => execute(params, deps),
	);
};
