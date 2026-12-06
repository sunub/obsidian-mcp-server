import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, test, vi } from "vitest";
import type { DocumentIndex } from "../../src/shared/markdown/types.js";
import type { EnrichedDocument } from "../../src/shared/vault-manager/types.js";
import type { VaultManager } from "../../src/shared/vault-manager/VaultManager.js";
import { execute } from "../../src/tools/vault_read/index.js";
import {
	DEFAULT_BACKLINK_LIMIT,
	vaultReadResponseSchema,
} from "../../src/tools/vault_read/params.js";
import { readVaultNote } from "../../src/tools/vault_read/read.js";

function firstText(result: CallToolResult): string {
	const first = result.content?.[0];
	if (!first || first.type !== "text") {
		throw new Error("Expected text content in tool result");
	}
	return first.text;
}

function createMockVaultManager(body: string, backlinkCount = 25) {
	const indexedDoc: DocumentIndex = {
		filePath: "/vault/notes/alpha.md",
		frontmatter: { title: "Alpha", tags: ["tag"] },
		contentLength: body.length,
		imageLinks: [],
		documentLinks: [],
	};

	const enrichedDoc: EnrichedDocument = {
		...indexedDoc,
		content: `---\ntitle: Alpha\ntags:\n  - tag\n---\n${body}`,
		backlinks: Array.from({ length: backlinkCount }).map((_, i) => ({
			filePath: `/vault/links/link-${i}.md`,
			title: `Link ${i}`,
		})),
	};

	const manager: Pick<
		VaultManager,
		"initialize" | "getDocumentInfo" | "toRelativePath"
	> = {
		initialize: vi.fn(async () => {}),
		getDocumentInfo: vi.fn(
			async (filename: string): Promise<EnrichedDocument | null> => {
				if (
					filename !== "notes/alpha.md" &&
					filename !== "alpha.md" &&
					filename !== "/vault/notes/alpha.md"
				) {
					return null;
				}
				return enrichedDoc;
			},
		),
		toRelativePath: vi.fn((filePath: string) =>
			filePath.replace(/^\/vault\//, ""),
		),
	};

	return manager as unknown as VaultManager;
}

async function readRaw(
	raw: string,
	params: { maxChars?: number; offset?: number } = {},
) {
	const manager = createMockVaultManager("", 0);
	const doc = await manager.getDocumentInfo("alpha.md");
	if (!doc) {
		throw new Error("Expected mock document");
	}
	doc.content = raw;
	const result = await readVaultNote(manager, {
		filename: "alpha.md",
		...params,
	});
	return vaultReadResponseSchema.parse(JSON.parse(firstText(result)));
}

describe("vault_read 도구", () => {
	test("기본 호출은 frontmatter를 제외한 본문 전체와 상한 내 백링크를 돌려준다", async () => {
		const body = "본문 내용입니다.\n둘째 줄입니다.";
		const manager = createMockVaultManager(body, 25);

		const result = await readVaultNote(manager, { filename: "notes/alpha.md" });

		expect(result.isError).toBe(false);
		const raw = firstText(result);
		expect(raw).not.toContain("\n");
		const payload = vaultReadResponseSchema.parse(JSON.parse(raw));
		expect(payload.path).toBe("notes/alpha.md");
		expect(payload.frontmatter.title).toBe("Alpha");
		expect(payload.content).toBe(body);
		expect(payload.totalChars).toBe(body.length);
		expect(payload.truncated).toBe(false);
		expect(payload.nextOffset).toBeUndefined();
		expect(payload.hint).toBeUndefined();
		expect(payload.backlinks).toHaveLength(DEFAULT_BACKLINK_LIMIT);
		expect(payload.backlinks[0]).toEqual({
			path: "links/link-0.md",
			title: "Link 0",
		});
		expect(payload.backlinksTotal).toBe(25);
	});

	test("maxChars를 넘으면 잘림 표시와 이어 읽기 offset을 돌려주고 이어 읽을 수 있다", async () => {
		const body = `${"A".repeat(300)}${"B".repeat(250)}`;
		const manager = createMockVaultManager(body, 2);

		const first = await readVaultNote(manager, {
			filename: "notes/alpha.md",
			maxChars: 300,
		});
		const firstPayload = vaultReadResponseSchema.parse(
			JSON.parse(firstText(first)),
		);

		expect(firstPayload.content).toBe("A".repeat(300));
		expect(firstPayload.totalChars).toBe(550);
		expect(firstPayload.truncated).toBe(true);
		expect(firstPayload.nextOffset).toBe(300);
		expect(firstPayload.hint).toContain("vault_read");
		expect(firstPayload.hint).toContain("offset=300");

		const second = await readVaultNote(manager, {
			filename: "notes/alpha.md",
			maxChars: 300,
			offset: firstPayload.nextOffset,
		});
		const secondPayload = vaultReadResponseSchema.parse(
			JSON.parse(firstText(second)),
		);

		expect(secondPayload.content).toBe("B".repeat(250));
		expect(secondPayload.truncated).toBe(false);
		expect(secondPayload.nextOffset).toBeUndefined();
		expect(secondPayload.hint).toBeUndefined();
	});

	test("문서를 찾지 못하면 vault_search 사용을 안내하는 오류를 돌려준다", async () => {
		const manager = createMockVaultManager("body", 0);

		const result = await readVaultNote(manager, { filename: "missing.md" });

		expect(result.isError).toBe(true);
		const text = firstText(result);
		expect(text).toContain("Document not found: missing.md");
		expect(text).toContain("vault_search");
		expect(text).not.toContain("list_all");
	});

	test.each([
		[
			"title이 없고 임의 속성이 있는 노트",
			"---\ntags: [real-tag]\nstatus: draft\naliases:\n  - other\n---\n본문",
			{ tags: ["real-tag"], status: "draft", aliases: ["other"] },
		],
		[
			"타입이 스키마와 다른 속성이 있는 노트",
			"---\ntitle: 2025\ntags: single\n---\n본문",
			{ title: 2025, tags: "single" },
		],
		["frontmatter가 없는 노트", "본문", {}],
	])("%s는 파일에 적힌 속성만 돌려준다", async (_name, raw, expected) => {
		const payload = await readRaw(raw);

		expect(payload.frontmatter).toEqual(expected);
		expect(payload.content).toBe("본문");
	});

	test.each([
		["YAML 문법이 깨진 노트", "---\ntags: [unclosed\n---\n본문"],
		["frontmatter가 객체가 아닌 노트", "---\n- item\n---\n본문"],
	])("%s는 원문을 본문으로 돌려준다", async (_name, raw) => {
		for (const payload of [await readRaw(raw), await readRaw(raw)]) {
			expect(payload.frontmatter).toEqual({});
			expect(payload.content).toBe(raw);
		}
	});

	test("나눠 읽어도 서로게이트 쌍이 깨지지 않는다", async () => {
		const body = `${"a".repeat(99)}😀${"b".repeat(99)}😀끝`;
		const chunks: string[] = [];
		let offset: number | undefined = 0;

		while (offset !== undefined) {
			const payload = await readRaw(body, { maxChars: 100, offset });
			chunks.push(payload.content);
			offset = payload.nextOffset;
		}

		expect(chunks.join("")).toBe(body);
		for (const chunk of chunks) {
			expect(chunk.isWellFormed()).toBe(true);
			expect(chunk.length).toBeLessThanOrEqual(100);
		}
	});

	test("offset이 서로게이트 쌍 중간이면 그 문자부터 돌려준다", async () => {
		const payload = await readRaw("a😀b", { offset: 2 });

		expect(payload.content).toBe("😀b");
	});

	test("VAULT_DIR_PATH가 비어 있으면 오류를 반환한다", async () => {
		const result = await execute(
			{ filename: "alpha.md" },
			{
				vaultRoot: () => "",
				getVaultManager: () => createMockVaultManager("body", 0),
			},
		);

		expect(result.isError).toBe(true);
	});
});
