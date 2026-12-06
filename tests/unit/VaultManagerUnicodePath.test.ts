import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { VaultManager } from "../../src/shared/vault-manager/VaultManager.js";

const nfd = (value: string) => value.normalize("NFD");
const nfc = (value: string) => value.normalize("NFC");

describe("VaultManager 유니코드 경로", () => {
	let root: string;
	let notePath: string;
	let manager: VaultManager;

	beforeEach(async () => {
		root = await fs.mkdtemp(path.join(os.tmpdir(), "vault-unicode-"));
		await fs.mkdir(path.join(root, nfd("폴더")));
		notePath = path.join(root, nfd("폴더"), nfd("한글.md"));
		await fs.writeFile(notePath, "---\ntitle: T\n---\n본문");
		await fs.writeFile(path.join(root, "source.md"), "[[한글]]");
		manager = new VaultManager(root);
		await manager.initialize();
	});

	afterEach(async () => {
		await fs.rm(root, { recursive: true, force: true });
	});

	test.each([
		["상대 경로", () => nfc("폴더/한글.md")],
		["확장자 없는 경로", () => nfc("폴더/한글")],
		["절대 경로", () => path.join(root, nfc("폴더/한글.md"))],
	])("NFD 파일을 NFC %s로 읽는다", async (_name, input) => {
		const doc = await manager.getDocumentInfo(input(), {
			includeBacklinks: true,
		});

		expect(doc?.filePath).toBe(notePath);
		expect(doc?.content).toContain("본문");
		expect(doc?.backlinks).toHaveLength(1);
	});

	test("NFC 경로로 갱신해도 같은 파일이 색인에 두 번 들어가지 않는다", async () => {
		await manager.writeDocument(nfc("폴더/한글.md"), { title: "new" });

		const documents = await manager.getAllDocuments();
		expect(documents).toHaveLength(2);
		expect(
			documents.find((doc) => doc.filePath === notePath)?.frontmatter.title,
		).toBe("new");
	});
});
