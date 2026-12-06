import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
	CallToolResult,
	ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { createToolError } from "@shared/mcp/createToolError.js";
import type { VaultManagerDeps } from "@shared/vault-manager/types.js";
import type { VaultManager } from "@shared/vault-manager/VaultManager.js";
import { type VaultReadParams, vaultReadParamsSchema } from "./params.js";
import { readVaultNote } from "./read.js";

export const name = "vault_read";

export const annotations: ToolAnnotations = {
	title: "Read Obsidian Note",
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
};

export const description = `
  Reads a Markdown (.md, .mdx) note from the Obsidian vault by filename or
  vault-relative path (such as a path returned by vault_search).

  Returns frontmatter (only the properties written in the file), the note body
  (content), totalChars, truncated, and up to 20 incoming backlinks (with
  backlinksTotal). If the frontmatter cannot be parsed, frontmatter is empty and
  content holds the raw file. By default returns up
  to 12000 characters of the note body. If truncated is true, pass offset set
  to nextOffset to continue reading the rest of the note.
`;

export const execute = async (
	params: VaultReadParams,
	deps: VaultManagerDeps,
): Promise<CallToolResult> => {
	const vaultDirPath = deps.vaultRoot();
	if (!vaultDirPath) {
		return createToolError(
			"VAULT_DIR_PATH environment variable is not set",
			"Set VAULT_DIR_PATH to your Obsidian vault directory",
		);
	}

	if (!params.filename?.trim()) {
		return createToolError(
			"filename parameter is required",
			'Provide a filename or vault-relative path, e.g. { filename: "meeting-notes.md" }',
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
		return await readVaultNote(vaultManager, params);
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
			inputSchema: vaultReadParamsSchema,
			annotations,
		},
		(params) => execute(params, deps),
	);
};
