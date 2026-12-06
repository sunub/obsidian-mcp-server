import { basename, extname } from "node:path";
import matter from "gray-matter";
import type { FrontMatter, ParsedMatter } from "./types.js";
import { FrontMatterSchema } from "./types.js";

function toFrontMatter(
	data: Record<string, unknown>,
	fileName: string,
): FrontMatter {
	const valid = Object.fromEntries(
		Object.entries(FrontMatterSchema.shape).flatMap(([key, schema]) => {
			const result = schema.safeParse(data[key]);
			return result.success && result.data !== undefined
				? [[key, result.data]]
				: [];
		}),
	);
	return FrontMatterSchema.parse({ title: fileName, ...valid });
}

export function parse(
	filePath: string,
	birthTime: string,
	text: string,
): ParsedMatter {
	const fileName = basename(filePath, extname(filePath));
	try {
		const parsed = matter(text);
		return {
			frontmatter: toFrontMatter(parsed.data, fileName),
			content: parsed.content,
		};
	} catch {
		return {
			frontmatter: FrontMatterSchema.parse({
				title: fileName,
				date: birthTime,
				category: "any",
				tags: [""],
				summary: text.slice(0, 200).replace(/\n/g, " "),
				slug: fileName.toLowerCase().replace(/\s+/g, "-"),
				completed: false,
			}),
			content: text,
		};
	}
}
