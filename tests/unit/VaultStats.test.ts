import { Client } from "@modelcontextprotocol/sdk/client";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { localEmbedder } from "../../src/shared/local-ai/Embedder.js";
import { SEARCH_SETUP_COMMAND } from "../../src/shared/searchStatus.js";
import type { VaultManager } from "../../src/shared/vault-manager/VaultManager.js";
import {
	execute,
	getVaultStats,
	name,
	register,
} from "../../src/tools/vault_stats/index.js";
import { vaultStatsResponseSchema } from "../../src/tools/vault_stats/params.js";

function createFakeVaultManager(): VaultManager {
	return {
		initialize: vi.fn(async () => undefined),
		getStats: vi.fn(() => ({
			totalFiles: 12,
			isInitialized: true,
			vaultPath: "/tmp/vault",
			ragStatus: {
				isIndexing: false,
				processed: 0,
				total: 0,
				progress: 0,
			},
		})),
	} as unknown as VaultManager;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("vault_stats 도구", () => {
	test("로컬 모델이 준비되면 status.md 필수 필드를 포함하고 setupCommand를 생략한다", async () => {
		vi.spyOn(localEmbedder, "checkModelPresence").mockResolvedValue(true);

		const result = await getVaultStats(createFakeVaultManager());
		expect(result.isError).toBe(false);

		const text = (result.content[0] as { text: string }).text;
		const payload = vaultStatsResponseSchema.parse(JSON.parse(text));
		expect(payload.vaultPath).toBe("/tmp/vault");
		expect(payload.isInitialized).toBe(true);
		expect(payload.totalFiles).toBe(12);
		expect(payload.ragStatus).toEqual({
			isIndexing: false,
			processed: 0,
			total: 0,
			progress: 0,
		});
		expect(payload.localModels).toEqual({
			embedderReady: true,
		});
		expect(payload.setupCommand).toBeUndefined();
	});

	test("로컬 모델이 없으면 setupCommand를 포함한다", async () => {
		vi.spyOn(localEmbedder, "checkModelPresence").mockResolvedValue(false);

		const result = await getVaultStats(createFakeVaultManager());
		const text = (result.content[0] as { text: string }).text;
		const payload = vaultStatsResponseSchema.parse(JSON.parse(text));

		expect(payload.localModels).toEqual({
			embedderReady: false,
		});
		expect(payload.setupCommand).toBe(SEARCH_SETUP_COMMAND);
	});

	test("VAULT_DIR_PATH가 비어 있으면 오류를 반환한다", async () => {
		const result = await execute(
			{},
			{
				vaultRoot: () => "",
				getVaultManager: () => createFakeVaultManager(),
			},
		);

		expect(result.isError).toBe(true);
	});

	test("MCP 서버에 vault_stats 이름으로 등록되고 호출된다", async () => {
		vi.spyOn(localEmbedder, "checkModelPresence").mockResolvedValue(true);
		const manager = createFakeVaultManager();
		const server = new McpServer({ name: "test", version: "0.0.0" });
		register(server, {
			vaultRoot: () => "/tmp/vault",
			getVaultManager: () => manager,
		});

		const client = new Client({ name: "test-client", version: "0.0.0" });
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

		try {
			const tools = (await client.listTools()).tools;
			expect(tools.map((tool) => tool.name)).toEqual([name]);

			const response = await client.callTool({
				name: "vault_stats",
				arguments: {},
			});
			expect(response.isError).toBe(false);
			const text = (response.content as { text: string }[])[0]?.text ?? "";
			const payload = vaultStatsResponseSchema.parse(JSON.parse(text));
			expect(payload.totalFiles).toBe(12);
		} finally {
			await client.close();
			await server.close();
		}
	});
});
