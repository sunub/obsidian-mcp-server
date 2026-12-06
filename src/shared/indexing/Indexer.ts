import { readFile, stat } from "node:fs/promises";
import type { Semaphore } from "@shared/async/semaphore.js";
import * as LinkExtractor from "@shared/markdown/LinkExtractor.js";
import * as MatterParser from "@shared/markdown/MatterParser.js";
import type { DocumentIndex } from "@shared/markdown/types.js";
import { BacklinkIndex } from "./BacklinkIndex.js";
import { ChunkBM25Index } from "./keyword-search/index.js";

export interface KeywordSearchHit {
	document: DocumentIndex;
	score: number;
	chunk: string | null;
}

export class Indexer {
	private documentMap: Map<string, DocumentIndex> = new Map();
	private backlinkIndex: BacklinkIndex;
	private keywordIndex = new ChunkBM25Index();

	public get totalFiles(): number {
		return this.documentMap.size;
	}

	constructor(rootPath = "") {
		this.backlinkIndex = new BacklinkIndex(rootPath);
	}

	public async build(
		filePaths: string[],
		ioSemaphore: Semaphore,
	): Promise<void> {
		this.clear();
		const tasks = filePaths.map((filePath) =>
			this.processFile(filePath, ioSemaphore),
		);
		await Promise.all(tasks);
	}

	public async upsertFile(
		filePath: string,
		ioSemaphore: Semaphore,
	): Promise<void> {
		this.removeFileEntries(filePath);
		await this.processFile(filePath, ioSemaphore);
	}

	public removeFileEntries(filePath: string): void {
		this.backlinkIndex.remove(filePath);
		this.keywordIndex.removeDocument(filePath);
		this.documentMap.delete(filePath);
	}

	public search(keyword: string): DocumentIndex[] {
		return this.searchWithChunks(keyword).map((hit) => hit.document);
	}

	public searchWithChunks(
		keyword: string,
		minRelativeScore = 0,
	): KeywordSearchHit[] {
		const hits = this.keywordIndex.search(keyword);
		const scoreFloor = (hits[0]?.score ?? 0) * minRelativeScore;
		return hits
			.filter((hit) => hit.score >= scoreFloor)
			.flatMap((hit) => {
				const document = this.documentMap.get(hit.filePath);
				return document
					? [{ document, score: hit.score, chunk: hit.chunk }]
					: [];
			});
	}

	public getDocument(filePath: string): DocumentIndex | null {
		return this.documentMap.get(filePath) || null;
	}

	public resolvePath(filePath: string): string | null {
		if (this.documentMap.has(filePath)) {
			return filePath;
		}
		const normalized = filePath.normalize("NFC");
		for (const indexedPath of this.documentMap.keys()) {
			if (indexedPath.normalize("NFC") === normalized) {
				return indexedPath;
			}
		}
		return null;
	}

	public getAllDocuments(): DocumentIndex[] {
		return Array.from(this.documentMap.values());
	}

	public getBacklinks(filePath: string): string[] {
		return this.backlinkIndex.sourcesOf(filePath);
	}

	public clear(): void {
		this.documentMap.clear();
		this.keywordIndex.clear();
		this.backlinkIndex.clear();
	}

	private async processFile(
		filePath: string,
		ioSemaphore: Semaphore,
	): Promise<void> {
		await ioSemaphore.acquire();
		try {
			const fileContent = await readFile(filePath, "utf-8");
			const fileStat = await stat(filePath);
			const { frontmatter, content } = MatterParser.parse(
				filePath,
				fileStat.birthtime.toISOString(),
				fileContent,
			);

			const imageLinks = LinkExtractor.extractImageLinks(content);
			const documentLinks = LinkExtractor.extractDocumentLinks(content);

			const index: DocumentIndex = {
				filePath,
				frontmatter,
				contentLength: content.length,
				mtime: fileStat.mtime.getTime(),
				imageLinks,
				documentLinks,
			};

			this.documentMap.set(filePath, index);
			this.backlinkIndex.add(filePath, content);
			this.keywordIndex.addDocument({
				filePath,
				title: frontmatter.title ?? "",
				tags: frontmatter.tags ?? [],
				body: content,
			});
		} catch (error) {
			console.error(`파일 인덱싱 중 오류 발생: ${filePath}`, error);
		} finally {
			ioSemaphore.release();
		}
	}
}
