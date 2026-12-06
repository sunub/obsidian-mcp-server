import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { createToolError } from "@shared/mcp/createToolError.js";
import type { VaultManager } from "@shared/vault-manager/VaultManager.js";
import matter from "gray-matter";
import {
	DEFAULT_BACKLINK_LIMIT,
	DEFAULT_MAX_CHARS,
	type VaultReadParams,
} from "./params.js";

function splitNote(raw: string): {
	frontmatter: Record<string, unknown>;
	body: string;
} {
	try {
		const { data, content } = matter(raw, {});
		if (isPlainObject(data)) {
			return { frontmatter: data, body: content };
		}
	} catch {
		return { frontmatter: {}, body: raw };
	}
	return { frontmatter: {}, body: raw };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toCharBoundary(text: string, index: number): number {
	const splitsPair = (text.codePointAt(index - 1) ?? 0) > 0xffff;
	return splitsPair ? index - 1 : index;
}

export async function readVaultNote(
	vaultManager: VaultManager,
	params: VaultReadParams,
): Promise<CallToolResult> {
	await vaultManager.initialize();

	const doc = await vaultManager.getDocumentInfo(params.filename, {
		includeStats: false,
		includeBacklinks: true,
	});

	if (!doc) {
		return createToolError(
			`Document not found: ${params.filename}`,
			"Check the filename or search for the note with vault_search first.",
		);
	}

	const { frontmatter, body } = splitNote(doc.content);
	const totalChars = body.length;
	const offset = toCharBoundary(body, Math.min(params.offset ?? 0, totalChars));
	const maxChars = params.maxChars ?? DEFAULT_MAX_CHARS;
	const nextOffset = toCharBoundary(
		body,
		Math.min(offset + maxChars, totalChars),
	);
	const content = body.slice(offset, nextOffset);
	const truncated = nextOffset < totalChars;

	const path = vaultManager.toRelativePath(doc.filePath);
	const allBacklinks = (doc.backlinks ?? []).map((link) => ({
		path: vaultManager.toRelativePath(link.filePath),
		title: link.title,
	}));
	const backlinks = allBacklinks.slice(0, DEFAULT_BACKLINK_LIMIT);

	const payload = {
		path,
		frontmatter,
		content,
		totalChars,
		truncated,
		...(truncated
			? {
					nextOffset,
					hint: `Content truncated. Call vault_read with filename="${path}" and offset=${nextOffset} to continue reading.`,
				}
			: {}),
		backlinks,
		backlinksTotal: allBacklinks.length,
	};

	return {
		isError: false,
		content: [{ type: "text", text: JSON.stringify(payload) }],
	};
}
