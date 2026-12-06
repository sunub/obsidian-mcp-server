import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { type GoldenQuery, readGoldenSet } from "../lib/goldenSet.js";
import { ndcgAtK, recallAtK, reciprocalRankAtK } from "../lib/metrics.js";
import {
	AGENT_MODEL,
	type Arm,
	BUDGET,
	mcpToolId,
	SERVER_NAME,
	SYSTEM_PROMPT_P1,
	TOOL_NAMES,
	USAGE_LIMIT_PATTERN,
} from "./arms.js";

const SERVER_ENTRY = resolve(import.meta.dirname, "evalServer.ts");
const TSX_LOADER = import.meta.resolve("tsx");
const MAX_BUDGET_USD_PER_RUN = "1";

interface TrajectoryEvent {
	tool: string;
	event?: string;
	args?: Record<string, unknown>;
	isError?: boolean;
	result?: string;
}

interface StreamSummary {
	exposedTools: string[];
	model: string | null;
	turns: number | null;
	costUsd: number | null;
	usage: unknown;
	stopReason: string | null;
}

interface RunRecord {
	queryId: string;
	type: string;
	arm: Arm;
	rep: number;
	wallMs: number;
	searchCalls: number;
	readCalls: number;
	distinctQueries: number;
	budgetExhausted: boolean;
	submitted: boolean;
	abstain: boolean;
	rawRanking: string[];
	ranking: string[];
	hallucinatedPaths: number;
	stream: StreamSummary;
	toolIsolationOk: boolean;
	searchModes: string[];
	rrStrict: number;
	rrLenient: number;
	recall10Lenient: number;
	ndcg10: number;
}

function readJsonl<T>(path: string): T[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim())
		.map((line) => JSON.parse(line) as T);
}

function summarizeStream(streamPath: string): StreamSummary {
	const events = readJsonl<Record<string, unknown>>(streamPath);
	const init = events.find((e) => e["type"] === "system" && e["subtype"] === "init");
	const result = events.find((e) => e["type"] === "result");
	return {
		exposedTools: (init?.["tools"] as string[] | undefined) ?? [],
		model: (init?.["model"] as string | undefined) ?? null,
		turns: (result?.["num_turns"] as number | undefined) ?? null,
		costUsd: (result?.["total_cost_usd"] as number | undefined) ?? null,
		usage: result?.["usage"] ?? null,
		stopReason: (result?.["subtype"] as string | undefined) ?? null,
	};
}

function findAbortReason(streamPath: string): string | null {
	const result = readJsonl<Record<string, unknown>>(streamPath).find(
		(event) => event["type"] === "result",
	);
	if (!result) return "no result event in stream";
	const body = String(result["result"] ?? "");
	if (USAGE_LIMIT_PATTERN.test(body)) return body.slice(0, 200);
	if (result["is_error"] === true) return `is_error: ${body.slice(0, 200)}`;
	return null;
}

function loadFinished(runsPath: string): RunRecord[] {
	return existsSync(runsPath)
		? (JSON.parse(readFileSync(runsPath, "utf8")) as RunRecord[])
		: [];
}

function runClaude(options: {
	query: string;
	mcpConfigPath: string;
	cwd: string;
	streamPath: string;
}): Promise<void> {
	const allowed = TOOL_NAMES.map(mcpToolId).join(",");
	const args = [
		"-p",
		"--model",
		AGENT_MODEL,
		"--system-prompt",
		SYSTEM_PROMPT_P1,
		"--mcp-config",
		options.mcpConfigPath,
		"--strict-mcp-config",
		"--tools",
		"",
		"--allowedTools",
		allowed,
		"--permission-mode",
		"dontAsk",
		"--output-format",
		"stream-json",
		"--verbose",
		"--max-turns",
		String(BUDGET.turns),
		"--max-budget-usd",
		MAX_BUDGET_USD_PER_RUN,
		"--no-session-persistence",
		"--disable-slash-commands",
		"--setting-sources",
		"project",
	];
	return new Promise((resolvePromise, reject) => {
		const child = spawn("claude", args, {
			cwd: options.cwd,
			stdio: ["pipe", "pipe", "pipe"],
		});
		const chunks: Buffer[] = [];
		const errors: Buffer[] = [];
		child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
		const timer = setTimeout(() => child.kill("SIGKILL"), BUDGET.wallClockMs);
		child.on("error", reject);
		child.on("close", (code) => {
			clearTimeout(timer);
			writeFileSync(options.streamPath, Buffer.concat(chunks));
			if (code !== 0) {
				const stderr = Buffer.concat(errors).toString("utf8").slice(0, 500);
				console.error(`  claude exited ${code}: ${stderr}`);
			}
			resolvePromise();
		});
		child.stdin.end(options.query);
	});
}

function scoreRun(
	query: GoldenQuery,
	arm: Arm,
	rep: number,
	wallMs: number,
	trajectoryPath: string,
	streamPath: string,
): RunRecord {
	const events = readJsonl<TrajectoryEvent>(trajectoryPath);
	const searches = events.filter((e) => e.tool === "vault_search" && !e.event);
	const reads = events.filter((e) => e.tool === "vault_read" && !e.event);
	const submit = events.find((e) => e.tool === "submit_ranking");

	const seen = new Set<string>();
	const searchModes: string[] = [];
	for (const event of searches) {
		if (event.isError || !event.result) continue;
		const payload = JSON.parse(event.result) as {
			search_status?: { mode?: string };
			documents?: Array<{ path: string }>;
		};
		searchModes.push(payload.search_status?.mode ?? "unknown");
		for (const document of payload.documents ?? []) seen.add(document.path);
	}

	const rawRanking = ((submit?.args?.["ranking"] as string[] | undefined) ?? []);
	const abstain = (submit?.args?.["abstain"] as boolean | undefined) ?? false;
	const ranking: string[] = [];
	let hallucinatedPaths = 0;
	for (const path of rawRanking) {
		if (!seen.has(path)) hallucinatedPaths += 1;
		else if (!ranking.includes(path)) ranking.push(path);
	}

	const stream = summarizeStream(streamPath);
	const allowedIds = new Set(TOOL_NAMES.map(mcpToolId));
	return {
		queryId: query.id,
		type: query.type,
		arm,
		rep,
		wallMs,
		searchCalls: searches.length,
		readCalls: reads.length,
		distinctQueries: new Set(searches.map((e) => String(e.args?.["query"]))).size,
		budgetExhausted: events.some((e) => e.event === "budget_exhausted"),
		submitted: submit !== undefined,
		abstain,
		rawRanking,
		ranking,
		hallucinatedPaths,
		stream,
		toolIsolationOk:
			stream.exposedTools.length > 0 &&
			stream.exposedTools.every((tool) => allowedIds.has(tool)),
		searchModes,
		rrStrict: reciprocalRankAtK(ranking, query.relevant, 10),
		rrLenient: reciprocalRankAtK(ranking, query.relevant_lenient, 10),
		recall10Lenient: recallAtK(ranking, query.relevant_lenient, 10),
		ndcg10: ndcgAtK(ranking, query.grades, 10),
	};
}

async function main() {
	const { values } = parseArgs({
		options: {
			vault: { type: "string" },
			queries: { type: "string", default: "eval/search/queries.jsonl" },
			ids: { type: "string" },
			arms: { type: "string", default: "A3,A4" },
			reps: { type: "string", default: "1" },
			subset: { type: "string" },
			out: { type: "string" },
		},
	});
	const vaultPath = resolve(values.vault ?? process.env["VAULT_DIR_PATH"] ?? "");
	if (!values.vault && !process.env["VAULT_DIR_PATH"]) {
		throw new Error("--vault or VAULT_DIR_PATH is required");
	}
	const idFilter = new Set((values.ids ?? "").split(",").filter(Boolean));
	const subset = values.subset
		? (
				JSON.parse(readFileSync(resolve(values.subset), "utf8")) as {
					queries: Array<{ id: string; file: string; keywordRrStrict: number }>;
				}
			).queries.filter((row) => row.keywordRrStrict < 1)
		: [];
	const subsetIds = new Set(subset.map((row) => row.id));
	const queryFiles = values.subset
		? [...new Set(subset.map((row) => row.file))]
		: (values.queries as string).split(",");
	const queries = (
		await Promise.all(queryFiles.map((file) => readGoldenSet(resolve(file))))
	)
		.flat()
		.filter(
			(q) =>
				(idFilter.size === 0 || idFilter.has(q.id)) &&
				(!values.subset || subsetIds.has(q.id)),
		);
	if (queries.length === 0) throw new Error("no queries selected");
	const arms = (values.arms as string).split(",") as Arm[];
	const reps = Number.parseInt(values.reps as string, 10);

	const runId = new Date().toISOString().replace(/[:.]/g, "-");
	const outDir = resolve(values.out ?? join("eval/search/agentic", runId));
	mkdirSync(outDir, { recursive: true });
	const sandboxCwd = mkdtempSync(join(tmpdir(), "agentic-eval-cwd-"));

	const runsPath = join(outDir, "runs.json");
	const records: RunRecord[] = loadFinished(runsPath);
	const finished = new Set(
		records.map((record) => `${record.arm}/${record.queryId}/${record.rep}`),
	);
	for (const query of queries) {
		for (const arm of arms) {
			for (let rep = 1; rep <= reps; rep += 1) {
				if (finished.has(`${arm}/${query.id}/${rep}`)) continue;
				const label = `${arm}/${query.id}-r${rep}`;
				const runDir = join(outDir, arm, `${query.id}-r${rep}`);
				mkdirSync(runDir, { recursive: true });
				const trajectoryPath = join(runDir, "trajectory.jsonl");
				const streamPath = join(runDir, "stream.jsonl");
				const mcpConfigPath = join(runDir, "mcp.json");
				writeFileSync(trajectoryPath, "");
				writeFileSync(
					mcpConfigPath,
					JSON.stringify({
						mcpServers: {
							[SERVER_NAME]: {
								command: process.execPath,
								args: ["--import", TSX_LOADER, SERVER_ENTRY],
								env: {
									VAULT_DIR_PATH: vaultPath,
									EVAL_ARM: arm,
									EVAL_TRAJECTORY: trajectoryPath,
								},
							},
						},
					}),
				);
				console.error(`[run] ${label}: ${query.query.slice(0, 40)}`);
				const startedAt = Date.now();
				await runClaude({
					query: query.query,
					mcpConfigPath,
					cwd: sandboxCwd,
					streamPath,
				});
				const abortReason = findAbortReason(streamPath);
				if (abortReason) {
					console.error(`[abort] ${label}: ${abortReason}`);
					process.exit(2);
				}
				const record = scoreRun(
					query,
					arm,
					rep,
					Date.now() - startedAt,
					trajectoryPath,
					streamPath,
				);
				records.push(record);
				writeFileSync(runsPath, JSON.stringify(records, null, 2));
				console.error(
					`  search=${record.searchCalls} read=${record.readCalls} submitted=${record.submitted} rrLenient=${record.rrLenient.toFixed(3)} isolation=${record.toolIsolationOk} ${record.wallMs}ms`,
				);
			}
		}
	}

	console.error(`[done] ${outDir}`);
}

await main();
