import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CompatibilityCallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ZodSchema, z } from "zod";
import state from "../src/config";
import createMcpServer from "../src/server";
import { ServerLifecycle } from "../src/shared/lifecycle/ServerLifecycle";
import { localEmbedder } from "../src/shared/local-ai/Embedder";
import { FrontMatterSchema } from "../src/shared/markdown/types";
import { vaultReadResponseSchema } from "../src/tools/vault_read/params";
import { SearchSuccessSchema } from "../src/tools/vault_search/params";
import {
	type VaultStatsResponse,
	vaultStatsResponseSchema,
} from "../src/tools/vault_stats/params";
import demo_data from "./assets/demo_data";

const TEST_VAULT_PATH = path.join(process.cwd(), "test-vault");

async function safeRm(targetPath: string) {
	for (let i = 0; i < 5; i++) {
		try {
			await fs.rm(targetPath, { recursive: true, force: true });
			return;
		} catch (err: unknown) {
			if (i === 4) throw err;
			await new Promise((resolve) => setTimeout(resolve, 200));
		}
	}
}

async function parseAndValidateResponse<T extends ZodSchema>(
	response: CompatibilityCallToolResult,
	schema: T,
): Promise<z.infer<T>> {
	expect(response.isError).toBe(false);
	const responseContent = response.content as { type: string; text: string }[];
	const responseText = JSON.parse(responseContent[0].text);
	const parsed = schema.safeParse(responseText);

	if (!parsed.success) {
		console.error("Schema validation failed:", parsed.error.format());
		throw new Error("Response schema validation failed");
	}

	return parsed.data;
}

async function waitForIndexing(mcpClient: Client, expectedCount: number) {
	const maxRetries = 20;
	for (let i = 0; i < maxRetries; i++) {
		const response = await mcpClient.callTool({
			name: "vault_stats",
			arguments: {},
		});

		const data = (await parseAndValidateResponse(
			response,
			vaultStatsResponseSchema,
		)) as VaultStatsResponse;

		if (data.totalFiles === expectedCount) {
			return data;
		}
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	throw new Error(
		`Indexing timeout: Expected ${expectedCount} docs, but server reports different count.`,
	);
}

describe("Obsidian MCP Server E2E Tests", () => {
	let mcpClient: Client;
	let embeddedServer: ReturnType<typeof createMcpServer> | null = null;

	beforeAll(async () => {
		await safeRm(TEST_VAULT_PATH);
		await fs.mkdir(TEST_VAULT_PATH, { recursive: true });

		for (const { title, tags, content } of demo_data) {
			const tagsYaml = tags.map((tag) => `  - ${tag}`).join("\n");
			const frontmatter = `---\ntitle: ${title}\ntags:\n${tagsYaml}\n---\n\n`;
			const fileName = `${title.replace(/[/\\?%*:|"<>]/g, "-")}.md`;
			await fs.writeFile(
				path.join(TEST_VAULT_PATH, fileName),
				frontmatter + content.text,
			);
		}

		mcpClient = new Client({ name: "test-client", version: "1.0.0" });
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();

		state.vaultPath = TEST_VAULT_PATH;
		embeddedServer = createMcpServer(new ServerLifecycle());
		await embeddedServer.connect(serverTransport);
		await mcpClient.connect(clientTransport);

		await waitForIndexing(mcpClient, demo_data.length);
		try {
			await localEmbedder.init();
		} catch {}
	});

	afterAll(async () => {
		if (mcpClient) await mcpClient.close();
		if (embeddedServer) await embeddedServer.close();
		await safeRm(TEST_VAULT_PATH);
	});

	test("서버에 등록된 모든 도구 목록이 확정된 구성과 정확히 일치한다", async () => {
		const toolsResult = await mcpClient.listTools();
		const toolNames = toolsResult.tools.map((tool) => tool.name).sort();

		expect(toolNames).toEqual([
			"plan_apply",
			"plan_undo",
			"tidy_plan",
			"vault_read",
			"vault_search",
			"vault_stats",
			"write_property",
		]);
	});

	describe("Read-only Tools", () => {
		test("vault_stats - Vault 통계를 반환한다", async () => {
			const response = await mcpClient.callTool({
				name: "vault_stats",
				arguments: {},
			});

			const data = await parseAndValidateResponse(
				response,
				vaultStatsResponseSchema,
			);

			expect(data.totalFiles).toBe(demo_data.length);
			expect(data.isInitialized).toBe(true);
		});

		test("vault_search 후 반환된 path로 vault_read가 문서를 읽는다", async () => {
			const query = "Getting Started with Obsidian MCP Server";
			const searchResponse = await mcpClient.callTool({
				name: "vault_search",
				arguments: { query },
			});

			const searchData = await parseAndValidateResponse(
				searchResponse,
				SearchSuccessSchema,
			);

			expect(searchData.found).toBeGreaterThan(0);
			const matchedPath = searchData.documents[0]?.path ?? "";
			expect(matchedPath).toBe(`${query}.md`);

			const readResponse = await mcpClient.callTool({
				name: "vault_read",
				arguments: { filename: matchedPath },
			});

			const readData = await parseAndValidateResponse(
				readResponse,
				vaultReadResponseSchema,
			);
			const frontmatter = FrontMatterSchema.parse(readData.frontmatter);

			expect(readData.path).toBe(matchedPath);
			expect(frontmatter.title).toBe(query);
			expect(readData.content.length).toBeGreaterThan(0);
		}, 15000);
	});
});
