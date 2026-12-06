import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { VaultManagerDeps } from "@shared/vault-manager/types.js";
import type { VaultToolDeps } from "@shared/vault-ops/types.js";
import * as PlanTools from "./plan/index.js";
import * as TidyPlanTool from "./tidy/index.js";
import * as VaultReadTool from "./vault_read/index.js";
import * as VaultSearchTool from "./vault_search/index.js";
import * as VaultStatsTool from "./vault_stats/index.js";
import * as WriteObsidianPropertyTool from "./write_property/index.js";

export type ToolDeps = VaultToolDeps & VaultManagerDeps;

export type ToolModule = {
	register: (server: McpServer, deps: ToolDeps) => void;
};

export const toolsWithDeps: ToolModule[] = [
	VaultSearchTool,
	VaultReadTool,
	VaultStatsTool,
	WriteObsidianPropertyTool,
	TidyPlanTool,
	PlanTools,
];
