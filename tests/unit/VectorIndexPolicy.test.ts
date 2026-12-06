import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Index } from "@lancedb/lancedb";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import state from "../../src/config";
import {
	type VectorRecord,
	VectorDB,
} from "../../src/shared/indexing/VectorDB";

const ROW_COUNT = 300;
const originalVaultPath = state.vaultPath;

function unitVector(seed: number): number[] {
	const vector = Array.from({ length: 384 }, (_, i) =>
		Math.sin(seed * 31 + i * 7),
	);
	const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
	return vector.map((x) => x / norm);
}

function recordFor(index: number): VectorRecord {
	const filePath = `/vault/note-${index}.md`;
	return {
		id: `${filePath}_chunk_0`,
		filePath,
		fileName: `note-${index}.md`,
		chunkIndex: 0,
		content: `content ${index}`,
		context: "",
		vector: unitVector(index),
		metadata: {
			title: `note ${index}`,
			date: "",
			tags: "",
			summary: "",
			slug: "",
			category: "",
			completed: false,
		},
	};
}

describe("VectorDB index policy for small vaults", () => {
	let vaultDir: string;
	let db: VectorDB;

	beforeEach(async () => {
		vaultDir = await mkdtemp(join(tmpdir(), "vector-index-policy-"));
		state.vaultPath = vaultDir;
		db = new VectorDB();
		await db.upsertChunks(
			Array.from({ length: ROW_COUNT }, (_, i) => recordFor(i)),
		);
	});

	afterEach(async () => {
		state.vaultPath = originalVaultPath;
		await rm(vaultDir, { recursive: true, force: true });
	});

	test("does not create a vector index below the row threshold", async () => {
		await db.finalizeIndexing();

		const table = await db.getTable();
		expect(await table?.listIndices()).toEqual([]);
	});

	test("drops an existing vector index below the row threshold", async () => {
		const table = await db.getTable();
		await table?.createIndex("vector", {
			config: Index.ivfPq({
				numPartitions: 2,
				numSubVectors: 96,
				distanceType: "cosine",
			}),
		});
		expect(await table?.listIndices()).toHaveLength(1);

		await db.finalizeIndexing();

		const reopened = await db.getTable();
		expect(await reopened?.listIndices()).toEqual([]);
	});

	test("compacts fragments left by incremental upserts", async () => {
		for (let i = ROW_COUNT; i < ROW_COUNT + 10; i++) {
			await db.upsertChunks([recordFor(i)]);
		}
		const table = await db.getTable();
		const before = (await table?.stats())?.fragmentStats.numFragments ?? 0;
		expect(before).toBeGreaterThan(5);

		await db.finalizeIndexing();

		const reopened = await db.getTable();
		const after = (await reopened?.stats())?.fragmentStats.numFragments ?? 0;
		expect(after).toBeLessThan(before);
		expect(await reopened?.countRows()).toBe(ROW_COUNT + 10);
	});

	test("searches without an index and returns the nearest chunk first", async () => {
		await db.finalizeIndexing();

		const results = await db.search(unitVector(42), 5);

		expect(results).toHaveLength(5);
		expect(results[0]?.id).toBe("/vault/note-42.md_chunk_0");
		expect(results[0]?._distance).toBeCloseTo(0, 4);
	});
});
