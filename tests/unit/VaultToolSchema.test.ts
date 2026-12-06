import { Client } from "@modelcontextprotocol/sdk/client";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import createMcpServer from "../../src/server.js";
import { ServerLifecycle } from "../../src/shared/lifecycle/ServerLifecycle.js";

type ListedTool = {
	name: string;
	description?: string;
	inputSchema: {
		properties?: Record<string, unknown>;
		required?: string[];
	};
};

describe("분해된 Vault 도구 목록과 입력 스키마", () => {
	let client: Client;
	let toolsByName: Map<string, ListedTool>;

	beforeAll(async () => {
		const server = createMcpServer(new ServerLifecycle());
		client = new Client({ name: "test-client", version: "0.0.0" });
		const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
		const listed = (await client.listTools()).tools as unknown as ListedTool[];
		toolsByName = new Map(listed.map((tool) => [tool.name, tool]));
	});

	afterAll(async () => {
		await client.close();
	});

	test("확정된 도구 목록만 등록된다", () => {
		expect([...toolsByName.keys()].sort()).toEqual([
			"plan_apply",
			"plan_undo",
			"tidy_plan",
			"vault_read",
			"vault_search",
			"vault_stats",
			"write_property",
		]);
		expect(toolsByName.has("vault")).toBe(false);
	});

	test("vault_search는 query와 limit만 받고 quiet와 keyword를 받지 않는다", () => {
		const tool = toolsByName.get("vault_search");
		const properties = Object.keys(tool?.inputSchema.properties ?? {}).sort();

		expect(properties).toEqual(["limit", "query"]);
		expect(tool?.inputSchema.required).toEqual(["query"]);
		expect(tool?.description).toContain("core keywords");
		expect(tool?.description).toContain("vault_read");
	});

	test("vault_read는 filename, maxChars, offset만 받는다", () => {
		const tool = toolsByName.get("vault_read");
		const properties = Object.keys(tool?.inputSchema.properties ?? {}).sort();

		expect(properties).toEqual(["filename", "maxChars", "offset"]);
		expect(tool?.inputSchema.required).toEqual(["filename"]);
	});

	test.each([
		["vault_search", { query: "probe", quiet: true }],
		["vault_search", { query: "probe", keyword: "zzz" }],
		["vault_read", { filename: "a.md", compressionMode: "none" }],
		["vault_read", { filename: "a.md", quiet: true }],
		["vault_stats", { quiet: true }],
	])("%s는 선언하지 않은 입력이 있는 호출을 거부한다", async (name, args) => {
		const result = await client.callTool({ name, arguments: args });

		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.content)).toContain("Input validation error");
	});

	test.each([
		[{}],
		[undefined],
	])("vault_stats는 인자 %j 호출을 입력 오류 없이 받는다", async (args) => {
		const result = await client.callTool({
			name: "vault_stats",
			arguments: args,
		});

		expect(JSON.stringify(result.content)).not.toContain(
			"Input validation error",
		);
	});

	test("vault_stats는 입력 파라미터를 받지 않는다", () => {
		const tool = toolsByName.get("vault_stats");
		const properties = Object.keys(tool?.inputSchema.properties ?? {});

		expect(properties).toEqual([]);
	});
});
