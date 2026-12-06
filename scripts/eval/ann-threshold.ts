import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { connect, type Table } from "@lancedb/lancedb";
import { percentile } from "./lib/metrics.js";

const { values: args } = parseArgs({
	options: {
		vault: { type: "string", default: "../tmp-obsidian-vault" },
		sizes: { type: "string", default: "10000,25000,50000,100000,200000" },
		queries: { type: "string", default: "50" },
		warmup: { type: "string", default: "5" },
		limit: { type: "string", default: "30" },
		"p95-budget-ms": { type: "string", default: "50" },
	},
});

const SOURCE_TABLE = "obsidian_chunks";
const sizes = args.sizes.split(",").map(Number);
const queryCount = Number(args.queries);
const warmup = Number(args.warmup);
const limit = Number(args.limit);
const p95Budget = Number(args["p95-budget-ms"]);

type SourceRow = Record<string, unknown> & { vector: number[] };
type Layout = "single-write" | "fragmented";

async function readSourceRows(table: Table): Promise<SourceRow[]> {
	const rows = await table.query().toArray();
	return rows.map((row) => {
		const plain = JSON.parse(
			JSON.stringify(row, (_key, value) =>
				typeof value === "bigint" ? Number(value) : value,
			),
		) as Record<string, unknown>;
		return { ...plain, vector: Array.from(row.vector as Iterable<number>) };
	});
}

function cloneRows(
	source: SourceRow[],
	from: number,
	count: number,
): SourceRow[] {
	return Array.from({ length: count }, (_, i) => {
		const row = source[(from + i) % source.length] as SourceRow;
		return { ...row, id: `bench-${from + i}` };
	});
}

async function grow(
	table: Table | null,
	db: Awaited<ReturnType<typeof connect>>,
	source: SourceRow[],
	from: number,
	to: number,
	layout: Layout,
	rowsPerFragment: number,
): Promise<Table> {
	const step = layout === "fragmented" ? rowsPerFragment : to - from;
	let current = table;
	for (let at = from; at < to; at += step) {
		const batch = cloneRows(source, at, Math.min(step, to - at));
		if (current) {
			await current.add(batch);
		} else {
			current = await db.createTable("bench", batch);
		}
	}
	if (!current) throw new Error("table was not created");
	return current;
}

async function measure(table: Table, queryVectors: number[][]) {
	const latencies: number[] = [];
	for (let i = 0; i < warmup + queryCount; i++) {
		const query = queryVectors[i % queryVectors.length] as number[];
		const start = performance.now();
		await table
			.vectorSearch(query)
			.distanceType("cosine")
			.limit(limit)
			.toArray();
		const elapsed = performance.now() - start;
		if (i >= warmup) latencies.push(elapsed);
	}
	return {
		p50: percentile(latencies, 50),
		p95: percentile(latencies, 95),
	};
}

const vaultDb = await connect(join(args.vault, ".obsidian", "vector_cache"));
const sourceTable = await vaultDb.openTable(SOURCE_TABLE);
const stats = await sourceTable.stats();
const sourceRows = await readSourceRows(sourceTable);
const rowsPerFragment = Math.max(
	1,
	Math.round(stats.numRows / stats.fragmentStats.numFragments),
);
const queryVectors = Array.from({ length: queryCount }, (_, i) => {
	const row = sourceRows[
		Math.floor((i * sourceRows.length) / queryCount)
	] as SourceRow;
	return row.vector;
});

console.log(
	`source rows=${stats.numRows} fragments=${stats.fragmentStats.numFragments} rowsPerFragment=${rowsPerFragment} indices=${stats.numIndices}`,
);

const verdicts: Record<Layout, number | null> = {
	"single-write": null,
	fragmented: null,
};

for (const layout of ["single-write", "fragmented"] as const) {
	const dir = await mkdtemp(join(tmpdir(), "ann-threshold-"));
	try {
		const db = await connect(dir);
		let table: Table | null = null;
		let rows = 0;
		for (const size of sizes) {
			table = await grow(
				table,
				db,
				sourceRows,
				rows,
				size,
				layout,
				rowsPerFragment,
			);
			rows = size;
			const { p50, p95 } = await measure(table, queryVectors);
			const fragments = (await table.stats()).fragmentStats.numFragments;
			console.log(
				`layout=${layout} rows=${size} fragments=${fragments} p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms`,
			);
			if (p95 <= p95Budget) verdicts[layout] = size;
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

for (const layout of ["single-write", "fragmented"] as const) {
	console.log(
		`${layout}: largest measured rows with p95 <= ${p95Budget}ms = ${verdicts[layout] ?? "none"}`,
	);
}
