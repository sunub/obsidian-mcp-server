import { posix, relative, sep } from "node:path";
import { pathKey } from "@shared/vault-ops/ids.js";
import { parseLinks, resolveTarget } from "@shared/vault-ops/links.js";
import type { ParsedLink } from "@shared/vault-ops/types.js";

const NOTE_EXTENSION = /\.mdx?$/i;

function asMarkdownPath(filePath: string): string {
	return filePath.replace(/\.mdx$/i, ".md");
}

function decodeOrRaw(target: string): string {
	try {
		return decodeURIComponent(target);
	} catch {
		return target;
	}
}

function nameKey(target: string): string {
	return pathKey(posix.basename(target).replace(NOTE_EXTENSION, ""));
}

function linkNameKey(link: ParsedLink): string {
	const isMarkdown = link.form === "markdown" || link.form === "markdown-embed";
	return nameKey(isMarkdown ? decodeOrRaw(link.target) : link.target);
}

export class BacklinkIndex {
	private notesByName = new Map<string, Map<string, string>>();
	private linksByName = new Map<string, Map<string, ParsedLink[]>>();
	private namesBySource = new Map<string, Set<string>>();

	constructor(private readonly rootPath: string) {}

	public add(filePath: string, content: string): void {
		const from = this.toLinkPath(filePath);
		const name = nameKey(from);
		const notes = this.notesByName.get(name) ?? new Map<string, string>();
		notes.set(filePath, asMarkdownPath(from));
		this.notesByName.set(name, notes);

		const names = new Set<string>();
		for (const link of parseLinks(asMarkdownPath(from), content)) {
			const targetName = linkNameKey(link);
			const sources =
				this.linksByName.get(targetName) ?? new Map<string, ParsedLink[]>();
			const links = sources.get(filePath) ?? [];
			links.push({ ...link, target: link.target.replace(NOTE_EXTENSION, "") });
			sources.set(filePath, links);
			this.linksByName.set(targetName, sources);
			names.add(targetName);
		}
		this.namesBySource.set(filePath, names);
	}

	public remove(filePath: string): void {
		const name = nameKey(this.toLinkPath(filePath));
		const notes = this.notesByName.get(name);
		notes?.delete(filePath);
		if (notes?.size === 0) {
			this.notesByName.delete(name);
		}

		for (const targetName of this.namesBySource.get(filePath) ?? []) {
			const sources = this.linksByName.get(targetName);
			sources?.delete(filePath);
			if (sources?.size === 0) {
				this.linksByName.delete(targetName);
			}
		}
		this.namesBySource.delete(filePath);
	}

	public sourcesOf(filePath: string): string[] {
		const name = nameKey(this.toLinkPath(filePath));
		const notes = this.notesByName.get(name);
		const target = notes?.get(filePath);
		if (!notes || !target) {
			return [];
		}
		const candidates = [...notes.values()];
		return [...(this.linksByName.get(name) ?? [])]
			.filter(([, links]) =>
				links.some(
					(link) =>
						resolveTarget(link.target, link.form, link.from, candidates)
							.resolved === target,
				),
			)
			.map(([source]) => source);
	}

	public clear(): void {
		this.notesByName.clear();
		this.linksByName.clear();
		this.namesBySource.clear();
	}

	private toLinkPath(filePath: string): string {
		const path = this.rootPath ? relative(this.rootPath, filePath) : filePath;
		return path.split(sep).join("/");
	}
}
