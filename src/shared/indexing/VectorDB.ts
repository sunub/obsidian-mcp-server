import fs from "node:fs/promises";
import path from "node:path";
import type { Connection, Table } from "@lancedb/lancedb";
import { connect, Index } from "@lancedb/lancedb";
import { Semaphore } from "@shared/async/semaphore.js";
import { debugLogger } from "@shared/logger/debugLogger.js";
import * as arrow from "apache-arrow";
import state from "@/config.js";

export const INDEX_VERSION = 11;

const VECTOR_DIM = 384;

const ANN_MIN_ROWS = 200_000;

function partitionCountFor(rowCount: number): number {
	return Math.max(2, Math.floor(Math.sqrt(rowCount)));
}

export interface ChunkMetadata {
	id: string;
	filePath: string;
	fileName: string;
	chunkIndex: number;
	content: string;
	context?: string;
	metadata: {
		title: string;
		date: string;
		tags: string;
		summary: string;
		slug: string;
		category: string;
		completed: boolean;
	};
	[key: string]: unknown;
}

export interface VectorRecord extends ChunkMetadata {
	vector: number[];
}

interface MetaRecord {
	key: string;
	value: string;
	[key: string]: unknown;
}

interface FileMetaRecord {
	filePath: string;
	mtime: string;
	[key: string]: unknown;
}

const VaultDocumentSchema = new arrow.Schema([
	new arrow.Field("id", new arrow.Utf8()),
	new arrow.Field("filePath", new arrow.Utf8()),
	new arrow.Field("fileName", new arrow.Utf8()),
	new arrow.Field("chunkIndex", new arrow.Int32()),
	new arrow.Field("content", new arrow.Utf8()),
	new arrow.Field("context", new arrow.Utf8(), true),
	new arrow.Field(
		"vector",
		new arrow.FixedSizeList(
			VECTOR_DIM,
			new arrow.Field("item", new arrow.Float32(), true),
		),
	),
	new arrow.Field(
		"metadata",
		new arrow.Struct([
			new arrow.Field("title", new arrow.Utf8()),
			new arrow.Field("date", new arrow.Utf8()),
			new arrow.Field("tags", new arrow.Utf8()),
			new arrow.Field("summary", new arrow.Utf8()),
			new arrow.Field("slug", new arrow.Utf8()),
			new arrow.Field("category", new arrow.Utf8()),
			new arrow.Field("completed", new arrow.Bool()),
		]),
	),
]);

export class VectorDB {
	private tableName = "obsidian_chunks";
	private metaTableName = "obsidian_meta";
	private fileMetaTableName = "obsidian_file_meta";
	private db: Connection | null = null;
	private connectedDbPath: string | null = null;
	private verifiedDbPath: string | null = null;
	private warnedMismatchDbPath: string | null = null;
	private writeSemaphore = new Semaphore(1);

	private get dbPath(): string {
		if (!state.vaultPath) {
			throw new Error(
				"[VectorDB] state.vaultPath is not set. Database cannot be initialized.",
			);
		}
		const vaultDotObsidian = path.join(state.vaultPath, ".obsidian");
		return path.join(vaultDotObsidian, "vector_cache");
	}

	private async ensureDir() {
		try {
			await fs.mkdir(this.dbPath, { recursive: true });
		} catch (error) {
			debugLogger.error("Error creating vector cache directory:", error);
		}
	}

	async connect() {
		await this.ensureDir();
		return await connect(this.dbPath);
	}

	private async getDb(): Promise<Connection> {
		const targetPath = this.dbPath;
		if (!this.db || this.connectedDbPath !== targetPath) {
			this.db = await this.connect();
			this.connectedDbPath = targetPath;
			this.verifiedDbPath = null;
			this.warnedMismatchDbPath = null;
		}
		return this.db;
	}

	async getTable() {
		const db = await this.getDb();
		const tableNames = await db.tableNames();

		if (!tableNames.includes(this.tableName)) {
			return null;
		}
		return await db.openTable(this.tableName);
	}

	async checkAndMigrateIfNeeded(): Promise<boolean> {
		await this.writeSemaphore.acquire();
		try {
			const db = await this.connect();
			const tableNames = await db.tableNames();

			if (!tableNames.includes(this.metaTableName)) {
				const tablesToDrop = [this.tableName, this.fileMetaTableName];
				for (const t of tablesToDrop) {
					if (tableNames.includes(t)) {
						debugLogger.error(
							`[VectorDB] No meta table found but ${t} exists — dropping stale index.`,
						);
						await db.dropTable(t);
					}
				}
				await this.writeMetadata(db);
				this.db = null;
				return true;
			}

			const meta = await this.readMetadata(db);
			const storedVersion = Number.parseInt(
				(meta["index_version"] as string | undefined) ?? "0",
				10,
			);
			const storedModel = (meta["embed_model"] as string | undefined) ?? "";

			if (storedVersion !== INDEX_VERSION) {
				debugLogger.error(
					`[VectorDB] Index version mismatch (stored: v${storedVersion}/${storedModel}, current: v${INDEX_VERSION}) — rebuilding index.`,
				);
				const tablesToDrop = [
					this.tableName,
					this.metaTableName,
					this.fileMetaTableName,
				];
				for (const t of tablesToDrop) {
					if (tableNames.includes(t)) {
						await db.dropTable(t);
					}
				}
				await this.writeMetadata(db);
				this.db = null;
				return true;
			}

			debugLogger.info(`[VectorDB] Index is up-to-date (v${INDEX_VERSION}).`);

			return false;
		} finally {
			this.writeSemaphore.release();
		}
	}

	async resetIndex(): Promise<void> {
		await this.writeSemaphore.acquire();
		try {
			const db = await this.connect();
			const tableNames = await db.tableNames();
			const tablesToDrop = [
				this.tableName,
				this.metaTableName,
				this.fileMetaTableName,
			];
			for (const tableName of tablesToDrop) {
				if (tableNames.includes(tableName)) {
					await db.dropTable(tableName);
				}
			}
			await this.writeMetadata(db);
			this.db = null;
			this.connectedDbPath = null;
		} finally {
			this.writeSemaphore.release();
		}
	}

	private async readMetadata(
		db: Awaited<ReturnType<typeof connect>>,
	): Promise<Record<string, string>> {
		try {
			const table = await db.openTable(this.metaTableName);
			const rows = (await table.query().toArray()) as MetaRecord[];
			const result: Record<string, string> = {};
			for (const row of rows) {
				result[row.key] = row.value;
			}
			return result;
		} catch {
			return {};
		}
	}

	private async writeMetadata(
		db: Awaited<ReturnType<typeof connect>>,
	): Promise<void> {
		const records: MetaRecord[] = [
			{ key: "index_version", value: String(INDEX_VERSION) },
		];
		await db.createTable(this.metaTableName, records, { mode: "overwrite" });
		this.verifiedDbPath = this.dbPath;
		this.warnedMismatchDbPath = null;
	}

	async isIndexVersionCurrent(): Promise<boolean> {
		const targetPath = this.dbPath;
		if (this.verifiedDbPath === targetPath) {
			return true;
		}
		const db = await this.getDb();
		const tableNames = await db.tableNames();
		if (!tableNames.includes(this.metaTableName)) {
			return false;
		}
		const meta = await this.readMetadata(db);
		const storedVersion = Number.parseInt(
			(meta["index_version"] as string | undefined) ?? "0",
			10,
		);
		if (storedVersion !== INDEX_VERSION) {
			if (this.warnedMismatchDbPath !== targetPath) {
				this.warnedMismatchDbPath = targetPath;
				console.error(
					`[VectorDB] Stale vector index detected (stored: v${storedVersion}, expected: v${INDEX_VERSION}). Skipping vector search until re-indexed.`,
				);
			}
			return false;
		}
		this.verifiedDbPath = targetPath;
		return true;
	}

	async finalizeIndexing() {
		await this.writeSemaphore.acquire();
		try {
			const table = await this.getTable();
			if (!table) {
				return;
			}

			await this.compact(table);

			const rowCount = await table.countRows();
			if (rowCount < ANN_MIN_ROWS) {
				await this.dropVectorIndexes(table);
				return;
			}

			const numPartitions = partitionCountFor(rowCount);
			await table.createIndex("vector", {
				config: Index.ivfPq({
					numPartitions,
					numSubVectors: 96,
					distanceType: "cosine",
				}),
			});

			debugLogger.info(
				`[VectorDB] Created vector index with ${numPartitions} partitions for ${rowCount} rows.`,
			);
		} finally {
			this.writeSemaphore.release();
		}
	}

	private async compact(table: Table): Promise<void> {
		try {
			const { compaction } = await table.optimize();
			debugLogger.info(
				`[VectorDB] Compacted ${compaction.fragmentsRemoved} fragments into ${compaction.fragmentsAdded}.`,
			);
		} catch (error) {
			debugLogger.error("[VectorDB] Table compaction failed:", error);
		}
	}

	private async dropVectorIndexes(table: Table): Promise<void> {
		const indices = await table.listIndices();
		for (const index of indices) {
			if (index.columns.includes("vector")) {
				await table.dropIndex(index.name);
				debugLogger.info(
					`[VectorDB] Dropped vector index ${index.name}: fewer than ${ANN_MIN_ROWS} rows.`,
				);
			}
		}
	}

	async upsertChunks(records: VectorRecord[]) {
		await this.writeSemaphore.acquire();
		try {
			const db = await this.getDb();
			const tableNames = await db.tableNames();

			if (!tableNames.includes(this.tableName)) {
				await db.createEmptyTable(this.tableName, VaultDocumentSchema);
				if (!tableNames.includes(this.metaTableName)) {
					await this.writeMetadata(db);
				}
			}

			const table = await db.openTable(this.tableName);
			const filePaths = Array.from(new Set(records.map((r) => r.filePath)));

			const inClause = filePaths
				.map((fp) => `'${fp.replace(/'/g, "''")}'`)
				.join(", ");
			await table.delete(`filePath IN (${inClause})`);
			await table.add(records);
		} finally {
			this.writeSemaphore.release();
		}
	}

	async updateFileMeta(filePath: string, mtime: string) {
		await this.writeSemaphore.acquire();
		try {
			if (!this.db) {
				this.db = await this.connect();
			}
			const tableNames = await this.db.tableNames();

			if (!tableNames.includes(this.fileMetaTableName)) {
				await this.db.createTable(this.fileMetaTableName, [
					{ filePath, mtime },
				]);
				return;
			}

			const table = await this.db.openTable(this.fileMetaTableName);
			await table.delete(`filePath = '${filePath.replace(/'/g, "''")}'`);
			await table.add([{ filePath, mtime }]);
		} finally {
			this.writeSemaphore.release();
		}
	}

	async updateFileMetaBatch(entries: { filePath: string; mtime: string }[]) {
		if (entries.length === 0) return;
		await this.writeSemaphore.acquire();
		try {
			if (!this.db) {
				this.db = await this.connect();
			}
			const tableNames = await this.db.tableNames();

			if (!tableNames.includes(this.fileMetaTableName)) {
				await this.db.createTable(this.fileMetaTableName, entries);
				return;
			}

			const table = await this.db.openTable(this.fileMetaTableName);
			const inClause = entries
				.map((e) => `'${e.filePath.replace(/'/g, "''")}'`)
				.join(", ");
			await table.delete(`filePath IN (${inClause})`);
			await table.add(entries);
		} finally {
			this.writeSemaphore.release();
		}
	}

	async getFileMtime(filePath: string): Promise<string | null> {
		if (!this.db) {
			this.db = await this.connect();
		}
		const tableNames = await this.db.tableNames();
		if (!tableNames.includes(this.fileMetaTableName)) return null;

		const table = await this.db.openTable(this.fileMetaTableName);
		const rows = (await table
			.query()
			.where(`filePath = '${filePath.replace(/'/g, "''")}'`)
			.toArray()) as FileMetaRecord[];

		return rows.length > 0 ? rows[0].mtime : null;
	}

	async deleteByFilePath(filePath: string) {
		await this.writeSemaphore.acquire();
		try {
			const table = await this.getTable();
			if (table) {
				await table.delete(`filePath = '${filePath.replace(/'/g, "''")}'`);
			}
			if (!this.db) {
				this.db = await this.connect();
			}
			if ((await this.db.tableNames()).includes(this.fileMetaTableName)) {
				const fileMetaTable = await this.db.openTable(this.fileMetaTableName);
				await fileMetaTable.delete(
					`filePath = '${filePath.replace(/'/g, "''")}'`,
				);
			}
		} finally {
			this.writeSemaphore.release();
		}
	}

	async hasFile(filePath: string): Promise<boolean> {
		const table = await this.getTable();
		if (!table) return false;

		try {
			const count = await table.countRows(
				`filePath = '${filePath.replace(/'/g, "''")}'`,
			);
			return count > 0;
		} catch {
			return false;
		}
	}

	async search(queryVector: number[], limit = 5) {
		const table = await this.getTable();
		if (!table) return [];
		if (!(await this.isIndexVersionCurrent())) return [];

		const nprobes = partitionCountFor(await table.countRows());
		const results = await table
			.vectorSearch(queryVector)
			.distanceType("cosine")
			.nprobes(nprobes)
			.refineFactor(1)
			.limit(limit)
			.toArray();

		return results as (ChunkMetadata & {
			_distance: number;
			vector: number[];
		})[];
	}
}

export const vectorDB = new VectorDB();
