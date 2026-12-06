import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { mean, pairedBootstrap } from "../lib/metrics.js";

type Metric = "rrStrict" | "rrLenient" | "recall10Lenient" | "ndcg10";

const METRICS: Metric[] = ["rrStrict", "rrLenient", "recall10Lenient", "ndcg10"];
const ARMS = ["A3", "A4"] as const;

interface RunRecord {
	queryId: string;
	type: string;
	arm: string;
	rep: number;
	wallMs: number;
	searchCalls: number;
	readCalls: number;
	budgetExhausted: boolean;
	submitted: boolean;
	abstain: boolean;
	hallucinatedPaths: number;
	toolIsolationOk: boolean;
	stream: { costUsd: number | null };
	rrStrict: number;
	rrLenient: number;
	recall10Lenient: number;
	ndcg10: number;
}

interface SingleShot {
	id: string;
	keywordRrStrict: number;
	hybridRrStrict: number;
}

interface Paired {
	n: number;
	a3: number;
	a4: number;
	diff: number;
	ciLow: number;
	ciHigh: number;
}

const { values } = parseArgs({
	options: {
		runs: { type: "string" },
		subset: { type: "string", default: "eval/search/agentic/hard-subset.json" },
		out: { type: "string" },
	},
});
if (!values.runs) throw new Error("--runs <runs.json> is required");
const runsPath = resolve(values.runs);
const runs = JSON.parse(readFileSync(runsPath, "utf8")) as RunRecord[];
const singleShot = new Map(
	(
		JSON.parse(readFileSync(resolve(values.subset as string), "utf8")) as {
			queries: SingleShot[];
		}
	).queries.map((row) => [row.id, row]),
);

function byQuery(arm: string, metric: Metric, keep: (run: RunRecord) => boolean) {
	const groups = new Map<string, number[]>();
	for (const run of runs) {
		if (run.arm !== arm || !keep(run)) continue;
		groups.set(run.queryId, [...(groups.get(run.queryId) ?? []), run[metric]]);
	}
	return new Map([...groups].map(([id, rrs]) => [id, mean(rrs)]));
}

function paired(metric: Metric, keep: (run: RunRecord) => boolean): Paired {
	const a3 = byQuery("A3", metric, keep);
	const a4 = byQuery("A4", metric, keep);
	const ids = [...a3.keys()].filter((id) => a4.has(id)).sort();
	const x3 = ids.map((id) => a3.get(id) as number);
	const x4 = ids.map((id) => a4.get(id) as number);
	const { meanDiff, ciLow, ciHigh } = pairedBootstrap(x4, x3, 10000, 42);
	return { n: ids.length, a3: mean(x3), a4: mean(x4), diff: meanDiff, ciLow, ciHigh };
}

function layer(keep: (run: RunRecord) => boolean) {
	return Object.fromEntries(METRICS.map((metric) => [metric, paired(metric, keep)]));
}

function withinQueryVariance(arm: string): number[] {
	const groups = new Map<string, number[]>();
	for (const run of runs) {
		if (run.arm !== arm) continue;
		groups.set(run.queryId, [...(groups.get(run.queryId) ?? []), run.rrStrict]);
	}
	return [...groups.values()].map((rrs) => {
		const m = mean(rrs);
		return rrs.reduce((sum, rr) => sum + (rr - m) ** 2, 0) / (rrs.length - 1);
	});
}

function noiseShare(reps: number) {
	const v3 = withinQueryVariance("A3");
	const v4 = withinQueryVariance("A4");
	const a3 = byQuery("A3", "rrStrict", () => true);
	const a4 = byQuery("A4", "rrStrict", () => true);
	const diffs = [...a3.keys()].map((id) => (a3.get(id) as number) - (a4.get(id) as number));
	const m = mean(diffs);
	const observedVariance =
		diffs.reduce((sum, d) => sum + (d - m) ** 2, 0) / (diffs.length - 1);
	const noiseVariance = (mean(v3) + mean(v4)) / reps;
	return {
		sdWithinA3: Math.sqrt(mean(v3)),
		sdWithinA4: Math.sqrt(mean(v4)),
		observedPairedDiffVariance: observedVariance,
		noiseVarianceOfMeanDiff: noiseVariance,
		noiseShare: noiseVariance / observedVariance,
	};
}

function armOperations(arm: string) {
	const rows = runs.filter((run) => run.arm === arm);
	return {
		runs: rows.length,
		budgetExhaustedRate: mean(rows.map((run) => (run.budgetExhausted ? 1 : 0))),
		meanSearchCalls: mean(rows.map((run) => run.searchCalls)),
		meanReadCalls: mean(rows.map((run) => run.readCalls)),
		notSubmitted: rows.filter((run) => !run.submitted).length,
		abstained: rows.filter((run) => run.abstain).length,
		runsWithHallucinatedPaths: rows.filter((run) => run.hallucinatedPaths > 0).length,
		hallucinatedPaths: rows.reduce((sum, run) => sum + run.hallucinatedPaths, 0),
		toolIsolationFailures: rows.filter((run) => !run.toolIsolationOk).length,
		meanCostUsd: mean(rows.map((run) => run.stream.costUsd ?? 0)),
		totalCostUsd: rows.reduce((sum, run) => sum + (run.stream.costUsd ?? 0), 0),
		meanWallSeconds: mean(rows.map((run) => run.wallMs)) / 1000,
	};
}

function recovery() {
	const a3 = byQuery("A3", "rrStrict", () => true);
	const a4 = byQuery("A4", "rrStrict", () => true);
	const ids = [...a3.keys()];
	const kw = ids.map((id) => singleShot.get(id)?.keywordRrStrict as number);
	const hy = ids.map((id) => singleShot.get(id)?.hybridRrStrict as number);
	return {
		singleShotKeywordStrictMrr: mean(kw),
		singleShotHybridStrictMrr: mean(hy),
		a3RecoveryOverSingleShotKeyword: mean(ids.map((id, i) => (a3.get(id) as number) - (kw[i] as number))),
		a4GainOverSingleShotHybrid: mean(ids.map((id, i) => (a4.get(id) as number) - (hy[i] as number))),
	};
}

const reps = Math.max(...runs.map((run) => run.rep));
const report = {
	runsFile: runsPath,
	runs: runs.length,
	queries: new Set(runs.map((run) => run.queryId)).size,
	reps,
	all: layer(() => true),
	semantic: layer((run) => run.type === "semantic"),
	nonSemantic: layer((run) => run.type !== "semantic"),
	recovery: recovery(),
	noise: noiseShare(reps),
	operations: Object.fromEntries(ARMS.map((arm) => [arm, armOperations(arm)])),
};

const outPath = values.out ? resolve(values.out) : join(dirname(runsPath), "analysis.json");
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
