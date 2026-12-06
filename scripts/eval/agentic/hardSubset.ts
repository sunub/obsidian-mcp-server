import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getGlobalVaultManager } from "../../../build/shared/vault-manager/getVaultManager.js";
import { type GoldenQuery, readGoldenSet } from "../lib/goldenSet.js";
import { mean, reciprocalRankAtK } from "../lib/metrics.js";

const SEARCH_LIMIT = 10;
const OUTPUT_PATH = "eval/search/agentic/hard-subset.json";

const QUERY_SETS = [
	{ set: "core52", file: "eval/search/queries.jsonl" },
	{ set: "holdout15", file: "eval/search/queries-holdout.jsonl" },
	{ set: "final100", file: "eval/search/queries-final.jsonl" },
	{ set: "blind59", file: "eval/search/queries-blind-labeled.jsonl" },
] as const;

interface QueryScore {
	id: string;
	set: string;
	file: string;
	type: string;
	keywordRrStrict: number;
	hybridRrStrict: number;
	keywordRrLenient: number;
	hybridRrLenient: number;
}

const manager = getGlobalVaultManager();
await manager.initialize();
const hybridAvailable = Reflect.get(manager, "isLocalAIReady") === true;
if (!hybridAvailable) {
	throw new Error("local embedding models are not ready; hybrid path unavailable");
}

async function searchPaths(query: string, hybrid: boolean): Promise<string[]> {
	Reflect.set(manager, "isLocalAIReady", hybrid && hybridAvailable);
	const { results } = await manager.hybridSearch(query, SEARCH_LIMIT);
	return results.map(({ document }) => manager.toRelativePath(document.filePath));
}

async function score(
	set: string,
	file: string,
	query: GoldenQuery,
): Promise<QueryScore> {
	const keyword = await searchPaths(query.query, false);
	const hybrid = await searchPaths(query.query, true);
	return {
		id: query.id,
		set,
		file,
		type: query.type,
		keywordRrStrict: reciprocalRankAtK(keyword, query.relevant, SEARCH_LIMIT),
		hybridRrStrict: reciprocalRankAtK(hybrid, query.relevant, SEARCH_LIMIT),
		keywordRrLenient: reciprocalRankAtK(
			keyword,
			query.relevant_lenient,
			SEARCH_LIMIT,
		),
		hybridRrLenient: reciprocalRankAtK(
			hybrid,
			query.relevant_lenient,
			SEARCH_LIMIT,
		),
	};
}

const scored: QueryScore[] = [];
const unscorable: Record<string, number> = {};
for (const { set, file } of QUERY_SETS) {
	for (const query of await readGoldenSet(resolve(file))) {
		if (query.relevant.length === 0) {
			unscorable[set] = (unscorable[set] ?? 0) + 1;
			continue;
		}
		scored.push(await score(set, file, query));
	}
}

const summary = QUERY_SETS.map(({ set }) => {
	const rows = scored.filter((row) => row.set === set);
	const hard = rows.filter((row) => row.keywordRrStrict < 1);
	return {
		set,
		scored: rows.length,
		withoutStrictLabel: unscorable[set] ?? 0,
		keywordStrictMrr: mean(rows.map((row) => row.keywordRrStrict)),
		hybridStrictMrr: mean(rows.map((row) => row.hybridRrStrict)),
		keywordLenientMrr: mean(rows.map((row) => row.keywordRrLenient)),
		hybridLenientMrr: mean(rows.map((row) => row.hybridRrLenient)),
		keywordStrictBelowOne: hard.length,
		hybridBetterAmongHard: hard.filter(
			(row) => row.hybridRrStrict > row.keywordRrStrict,
		).length,
	};
});

const golden167 = scored.filter((row) => row.set !== "blind59");
const aggregate = {
	golden167: {
		scored: golden167.length,
		keywordLenientMrr: mean(golden167.map((row) => row.keywordRrLenient)),
		hybridLenientMrr: mean(golden167.map((row) => row.hybridRrLenient)),
	},
	hardTotal: scored.filter((row) => row.keywordRrStrict < 1).length,
};

mkdirSync(dirname(resolve(OUTPUT_PATH)), { recursive: true });
writeFileSync(
	resolve(OUTPUT_PATH),
	JSON.stringify({ summary, aggregate, queries: scored }, null, 2),
);
console.log(JSON.stringify({ summary, aggregate }, null, 2));
process.exit(0);
