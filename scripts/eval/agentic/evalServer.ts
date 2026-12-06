import { appendFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import * as vaultRead from "../../../build/tools/vault_read/index.js";
import { vaultReadParamsSchema } from "../../../build/tools/vault_read/params.js";
import * as vaultSearch from "../../../build/tools/vault_search/index.js";
import { vaultSearchParamsSchema } from "../../../build/tools/vault_search/params.js";
import { getGlobalVaultManager } from "../../../build/shared/vault-manager/getVaultManager.js";
import { type Arm, BUDGET } from "./arms.js";

const arm = process.env["EVAL_ARM"] as Arm;
const trajectoryPath = process.env["EVAL_TRAJECTORY"];
const vaultPath = process.env["VAULT_DIR_PATH"];
if ((arm !== "A3" && arm !== "A4") || !trajectoryPath || !vaultPath) {
	throw new Error("EVAL_ARM(A3|A4), EVAL_TRAJECTORY, VAULT_DIR_PATH are required");
}

const SETUP_COMMAND_SENTENCE =
	"When search quality matters to the user, you can mention setup_command.";

function flatten(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function requireReplace(text: string, from: string | RegExp, to: string) {
	const next = text.replace(from, to);
	if (next === text) {
		throw new Error(`tool description drifted, pattern not found: ${from}`);
	}
	return next;
}

function searchDescription(): string {
	const base = flatten(vaultSearch.description);
	const withoutSetup = requireReplace(base, SETUP_COMMAND_SENTENCE, "");
	if (arm === "A4") return flatten(withoutSetup);
	const keywordOnly = requireReplace(
		withoutSetup,
		"hybrid keyword (BM25) and semantic vector search",
		"keyword (BM25) search",
	);
	return flatten(
		requireReplace(keywordOnly, /Search results include search_status\..*$/, ""),
	);
}

const manager = getGlobalVaultManager();
await manager.initialize();
if (arm === "A3") {
	Reflect.set(manager, "isLocalAIReady", false);
}
const deps = { vaultRoot: () => vaultPath, getVaultManager: () => manager };

const seenPaths = new Set<string>();
let searchCalls = 0;
let readCalls = 0;

function record(event: Record<string, unknown>) {
	appendFileSync(
		trajectoryPath as string,
		`${JSON.stringify({ at: Date.now(), ...event })}\n`,
	);
}

function textOf(result: CallToolResult): string {
	return result.content
		.map((part) => (part.type === "text" ? part.text : ""))
		.join("");
}

function exhausted(tool: string): CallToolResult {
	record({ tool, event: "budget_exhausted" });
	return {
		isError: true,
		content: [
			{
				type: "text",
				text: `budget exhausted: no more ${tool} calls are allowed. Call submit_ranking now.`,
			},
		],
	};
}

function stripSetupCommand(result: CallToolResult): CallToolResult {
	if (result.isError) return result;
	const payload = JSON.parse(textOf(result)) as {
		search_status?: Record<string, unknown>;
		documents?: Array<{ path: string }>;
	};
	if (payload.search_status) {
		delete payload.search_status["setup_command"];
	}
	for (const document of payload.documents ?? []) {
		seenPaths.add(document.path);
	}
	return { ...result, content: [{ type: "text", text: JSON.stringify(payload) }] };
}

const server = new McpServer({ name: "agentic-eval-vault", version: "0.0.0" });

server.registerTool(
	vaultSearch.name,
	{
		title: vaultSearch.annotations.title ?? vaultSearch.name,
		description: searchDescription(),
		inputSchema: vaultSearchParamsSchema,
		annotations: vaultSearch.annotations,
	},
	async (params) => {
		if (searchCalls >= BUDGET.search) return exhausted(vaultSearch.name);
		searchCalls += 1;
		const result = stripSetupCommand(await vaultSearch.execute(params, deps));
		record({
			tool: vaultSearch.name,
			args: params,
			isError: result.isError ?? false,
			result: textOf(result),
		});
		return result;
	},
);

server.registerTool(
	vaultRead.name,
	{
		title: vaultRead.annotations.title ?? vaultRead.name,
		description: flatten(vaultRead.description),
		inputSchema: vaultReadParamsSchema,
		annotations: vaultRead.annotations,
	},
	async (params) => {
		if (readCalls >= BUDGET.read) return exhausted(vaultRead.name);
		readCalls += 1;
		const result = await vaultRead.execute(params, deps);
		record({
			tool: vaultRead.name,
			args: params,
			isError: result.isError ?? false,
			result: textOf(result),
		});
		return result;
	},
);

server.registerTool(
	"submit_ranking",
	{
		title: "Submit ranking",
		description:
			"Submit the final answer: up to 10 vault-relative note paths, most relevant first. Set abstain to true with an empty ranking if no note answers the question. Calling this ends the task.",
		inputSchema: {
			ranking: z.array(z.string()).max(10),
			abstain: z.boolean(),
		},
	},
	async (params) => {
		record({ tool: "submit_ranking", args: params });
		return { content: [{ type: "text", text: "recorded" }] };
	},
);

await server.connect(new StdioServerTransport());
