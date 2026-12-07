import { posix } from "node:path";
import {
	makeOpId,
	type Planner,
	type PlanOp,
	pathKey,
} from "@shared/vault-ops/index.js";

const DAILY_NOTE_FOLDER = "daily_note";
const DAILY_NOTE_NAME = /^(\d{4}|\d{2})[.-](\d{2})[.-](\d{2})\.md$/;
const YEARLESS_NAME = /^\d{2}[.-]\d{2}\.md$/;
const MONTH_FOLDER_NAME = /^\d{4}\.\d{2}$/;

function isDailyNoteDirectory(dir: string): boolean {
	return (
		dir === DAILY_NOTE_FOLDER ||
		(posix.dirname(dir) === DAILY_NOTE_FOLDER &&
			MONTH_FOLDER_NAME.test(posix.basename(dir)))
	);
}

function fullYear(year: string): string {
	return year.length === 2 ? `20${year}` : year;
}

function report(path: string, reason: string): PlanOp {
	return {
		id: makeOpId("report", `dailyNotes:${path}`),
		type: "report",
		paths: [path],
		tier: "report",
		reason,
	};
}

export const planDailyNotes: Planner = async ({ snapshot }) => {
	const takenPaths = new Set(snapshot.files.map((f) => pathKey(f.path)));
	const claimedDestinations = new Set<string>();
	const ops: PlanOp[] = [];

	const notes = snapshot.files
		.filter(
			(f) => f.kind === "note" && isDailyNoteDirectory(posix.dirname(f.path)),
		)
		.map((f) => f.path)
		.sort();

	for (const path of notes) {
		const name = posix.basename(path);
		const match = DAILY_NOTE_NAME.exec(name);
		if (match === null) {
			if (YEARLESS_NAME.test(name)) ops.push(report(path, "연도를 알 수 없음"));
			continue;
		}

		const year = fullYear(match[1]);
		const month = match[2];
		const destination = `${DAILY_NOTE_FOLDER}/${year}/${month}/${name}`;
		const key = pathKey(destination);
		if (takenPaths.has(key) || claimedDestinations.has(key)) {
			ops.push(report(path, "목적지에 같은 이름의 파일이 있음"));
			continue;
		}
		claimedDestinations.add(key);
		ops.push({
			id: makeOpId("move", path),
			type: "move",
			from: path,
			to: destination,
			tier: "bulk",
			reason: `${year}/${month} 폴더로 이동`,
		});
	}

	return { ops, needsTitle: [] };
};
