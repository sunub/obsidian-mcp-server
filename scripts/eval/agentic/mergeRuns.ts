import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { USAGE_LIMIT_PATTERN } from "./arms.js";

interface RunRecord {
	queryId: string;
	arm: string;
	rep: number;
	submitted: boolean;
}

interface SourcedRun {
	record: RunRecord;
	sourceDir: string;
}

function readRuns(dir: string): RunRecord[] {
	return JSON.parse(readFileSync(join(dir, "runs.json"), "utf8")) as RunRecord[];
}

function hitUsageLimit(sourceDir: string, record: RunRecord): boolean {
	const streamPath = join(
		sourceDir,
		record.arm,
		`${record.queryId}-r${record.rep}`,
		"stream.jsonl",
	);
	return readFileSync(streamPath, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter((event) => event["type"] === "result")
		.some((event) => USAGE_LIMIT_PATTERN.test(String(event["result"] ?? "")));
}

function keyOf(record: RunRecord): string {
	return `${record.arm}/${record.queryId}/${record.rep}`;
}

const { values } = parseArgs({
	options: {
		base: { type: "string" },
		rerun: { type: "string" },
		out: { type: "string" },
		reps: { type: "string", default: "3" },
	},
});
if (!values.base || !values.rerun || !values.out) {
	throw new Error("--base, --rerun, --out are required");
}
const baseDir = resolve(values.base);
const rerunDir = resolve(values.rerun);
const outDir = resolve(values.out);
const expectedReps = Number.parseInt(values.reps as string, 10);

const baseRuns = readRuns(baseDir);
const contaminated = baseRuns.filter(
	(record) => !record.submitted && hitUsageLimit(baseDir, record),
);
const contaminatedKeys = new Set(contaminated.map(keyOf));
const rerunRuns = readRuns(rerunDir);
const rerunKeys = new Set(rerunRuns.map(keyOf));

const keptBase = baseRuns.filter((record) => !contaminatedKeys.has(keyOf(record)));
const supersededBase = keptBase.filter((record) => rerunKeys.has(keyOf(record)));
const merged: SourcedRun[] = [
	...keptBase
		.filter((record) => !rerunKeys.has(keyOf(record)))
		.map((record) => ({ record, sourceDir: baseDir })),
	...rerunRuns.map((record) => ({ record, sourceDir: rerunDir })),
];

const counts = new Map<string, number>();
for (const { record } of merged) {
	const key = `${record.arm}/${record.queryId}`;
	counts.set(key, (counts.get(key) ?? 0) + 1);
}
const wrongCounts = [...counts.entries()].filter(([, n]) => n !== expectedReps);
const remainingLimitRuns = merged.filter(({ record, sourceDir }) =>
	hitUsageLimit(sourceDir, record),
);
const queryIds = new Set(merged.map(({ record }) => record.queryId));

const report = {
	baseRuns: baseRuns.length,
	contaminatedRemoved: contaminated.length,
	baseSupersededByRerun: supersededBase.length,
	rerunRuns: rerunRuns.length,
	mergedRuns: merged.length,
	queries: queryIds.size,
	groupsWithWrongCount: wrongCounts.length,
	usageLimitRunsRemaining: remainingLimitRuns.length,
};
mkdirSync(outDir, { recursive: true });
writeFileSync(
	join(outDir, "runs.json"),
	JSON.stringify(
		merged.map(({ record }) => record),
		null,
		2,
	),
);
writeFileSync(join(outDir, "merge-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (wrongCounts.length > 0 || remainingLimitRuns.length > 0) {
	console.error(`[invalid] wrong counts: ${JSON.stringify(wrongCounts.slice(0, 5))}`);
	process.exit(1);
}
