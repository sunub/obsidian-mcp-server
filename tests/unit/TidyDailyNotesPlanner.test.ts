import { describe, expect, test } from "vitest";
import { createLinkGraph } from "../../src/shared/vault-ops/graph.js";
import { DEFAULT_TIDY_OPTIONS } from "../../src/shared/vault-ops/types.js";
import { planDailyNotes } from "../../src/tools/tidy/planners/daily-notes.js";
import { file, notesReader, snapshotOf } from "../helpers/vaultOps.js";

function run(paths: string[]) {
	return planDailyNotes({
		snapshot: snapshotOf(paths.map((p) => file(p))),
		graph: createLinkGraph([]),
		options: DEFAULT_TIDY_OPTIONS,
		readNote: notesReader({}),
	});
}

describe("planDailyNotes", () => {
	test("daily_note 바로 아래 날짜 노트를 연/월 폴더로 옮긴다", async () => {
		const { ops, needsTitle } = await run([
			"daily_note/2026.12.07.md",
			"daily_note/2026-11-30.md",
		]);
		expect(needsTitle).toEqual([]);
		expect(ops).toEqual([
			expect.objectContaining({
				type: "move",
				from: "daily_note/2026-11-30.md",
				to: "daily_note/2026/11/2026-11-30.md",
				tier: "bulk",
			}),
			expect.objectContaining({
				type: "move",
				from: "daily_note/2026.12.07.md",
				to: "daily_note/2026/12/2026.12.07.md",
				tier: "bulk",
			}),
		]);
	});

	test("이미 정리된 노트와 날짜 이름이 아닌 노트, 다른 폴더는 건드리지 않는다", async () => {
		const { ops } = await run([
			"daily_note/2026/12/2026.12.07.md",
			"daily_note/메모.md",
			"other/2026.12.07.md",
		]);
		expect(ops).toEqual([]);
	});

	test("목적지에 같은 이름이 있으면 report로 남긴다", async () => {
		const { ops } = await run([
			"daily_note/2026.12.07.md",
			"daily_note/2026/12/2026.12.07.md",
		]);
		expect(ops).toEqual([
			expect.objectContaining({
				type: "report",
				paths: ["daily_note/2026.12.07.md"],
			}),
		]);
	});

	test("연도 2자리 이름은 20YY 폴더로, 월 폴더 안의 노트도 합친다", async () => {
		const { ops } = await run([
			"daily_note/26.01.13.md",
			"daily_note/2026.02/26.02.01.md",
		]);
		expect(ops).toEqual([
			expect.objectContaining({
				type: "move",
				from: "daily_note/2026.02/26.02.01.md",
				to: "daily_note/2026/02/26.02.01.md",
			}),
			expect.objectContaining({
				type: "move",
				from: "daily_note/26.01.13.md",
				to: "daily_note/2026/01/26.01.13.md",
			}),
		]);
	});

	test("연도가 없는 이름은 report로 남긴다", async () => {
		const { ops } = await run(["daily_note/05.29.md"]);
		expect(ops).toEqual([
			expect.objectContaining({
				type: "report",
				paths: ["daily_note/05.29.md"],
			}),
		]);
	});
});
