export type Arm = "A3" | "A4";

export const SERVER_NAME = "vault";
export const AGENT_MODEL = "claude-sonnet-5-5";

export const TOOL_NAMES = [
	"vault_search",
	"vault_read",
	"submit_ranking",
] as const;

export const BUDGET = {
	search: 6,
	read: 3,
	turns: 10,
	wallClockMs: 180_000,
} as const;

export const SYSTEM_PROMPT_P1 = `You help find notes in a personal Obsidian vault. Given a question, use the
tools to find the notes that best answer it, then call submit_ranking with up
to 10 note paths, most relevant first. If the vault has no note that answers
the question, call submit_ranking with an empty list and abstain set to true.
You have a limited number of tool calls.`;

export function mcpToolId(tool: (typeof TOOL_NAMES)[number]): string {
	return `mcp__${SERVER_NAME}__${tool}`;
}

export const USAGE_LIMIT_PATTERN = /hit your.*limit/i;
