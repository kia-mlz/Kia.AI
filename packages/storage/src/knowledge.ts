import { createHash, randomUUID } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export type KnowledgeSourceKind = "project" | "github" | "web" | "note";

export interface KnowledgeSourceRecord {
  id: string;
  kind: KnowledgeSourceKind;
  target: string;
  title: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface KnowledgeChunkRecord {
  id: string;
  sourceId: string;
  path: string;
  seq: number;
  content: string;
  contentHash: string;
  createdAt: string;
}

export interface KnowledgeEmbeddingRecord {
  chunkId: string;
  model: string;
  dimensions: number;
  vector: Float32Array;
  createdAt: string;
}

export interface KnowledgeChunkInput {
  path: string;
  seq: number;
  content: string;
  contentHash: string;
}

export interface LearningRunRecord {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  sources: number;
  chunksAdded: number;
  chunksRemoved: number;
  embedded: number;
  error: string | null;
}

interface SourceRow {
  id: string;
  kind: KnowledgeSourceKind;
  target: string;
  title: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  last_synced_at: string | null;
  last_error: string | null;
}

interface ChunkRow {
  id: string;
  source_id: string;
  path: string;
  seq: number;
  content: string;
  content_hash: string;
  created_at: string;
}

interface ChunkEmbeddingRow extends ChunkRow {
  model: string;
  dimensions: number;
  vector: Uint8Array;
}

/**
 * Local knowledge base used by the continuous learning loop: sources (project
 * folders, GitHub repos, web pages, notes), their text chunks, chunk
 * embeddings, and the history of learning runs.
 */
export class KnowledgeStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  addSource(input: { kind: KnowledgeSourceKind; target: string; title?: string }): {
    source: KnowledgeSourceRecord;
    duplicate: boolean;
  } {
    const target = input.target.trim();
    if (target.length === 0) throw new Error("Knowledge source target must not be empty.");
    const existing = this.findSource(input.kind, target);
    if (existing) return { source: existing, duplicate: true };
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.db
      .query(
        `INSERT INTO knowledge_sources (id, kind, target, title, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(id, input.kind, target, (input.title ?? "").trim(), now, now);
    const source = this.getSource(id);
    if (!source) throw new Error("Knowledge source insert failed.");
    return { source, duplicate: false };
  }

  getSource(id: string): KnowledgeSourceRecord | undefined {
    const row = this.database.db
      .query<SourceRow, [string]>("SELECT * FROM knowledge_sources WHERE id = ?")
      .get(id);
    return row ? toSource(row) : undefined;
  }

  findSource(kind: KnowledgeSourceKind, target: string): KnowledgeSourceRecord | undefined {
    const row = this.database.db
      .query<SourceRow, [string, string]>(
        "SELECT * FROM knowledge_sources WHERE kind = ? AND target = ?",
      )
      .get(kind, target.trim());
    return row ? toSource(row) : undefined;
  }

  listSources(): KnowledgeSourceRecord[] {
    return this.database.db
      .query<SourceRow, []>("SELECT * FROM knowledge_sources ORDER BY created_at ASC, rowid ASC")
      .all()
      .map(toSource);
  }

  updateSource(
    id: string,
    input: { title?: string; enabled?: boolean; target?: string },
  ): KnowledgeSourceRecord | undefined {
    const current = this.getSource(id);
    if (!current) return undefined;
    const target = input.target === undefined ? current.target : input.target.trim();
    if (target.length === 0) throw new Error("Knowledge source target must not be empty.");
    this.database.db
      .query(
        "UPDATE knowledge_sources SET title = ?, target = ?, enabled = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        input.title === undefined ? current.title : input.title.trim(),
        target,
        (input.enabled === undefined ? current.enabled : input.enabled) ? 1 : 0,
        new Date().toISOString(),
        id,
      );
    return this.getSource(id);
  }

  markSynced(id: string, error: string | null = null): void {
    const now = new Date().toISOString();
    this.database.db
      .query(
        "UPDATE knowledge_sources SET last_synced_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, error, now, id);
  }

  removeSource(id: string): boolean {
    const result = this.database.db.query("DELETE FROM knowledge_sources WHERE id = ?").run(id);
    return result.changes > 0;
  }

  /**
   * Replace the chunks of one source with a new list. Chunks with a hash that
   * already exists keep their id (and so their embedding); chunks that are no
   * longer present are removed.
   */
  replaceChunks(
    sourceId: string,
    chunks: readonly KnowledgeChunkInput[],
  ): { added: number; kept: number; removed: number } {
    const now = new Date().toISOString();
    let added = 0;
    let kept = 0;
    let removed = 0;
    const run = this.database.db.transaction(() => {
      const existing = this.database.db
        .query<{ id: string; content_hash: string }, [string]>(
          "SELECT id, content_hash FROM knowledge_chunks WHERE source_id = ?",
        )
        .all(sourceId);
      const byHash = new Map(existing.map((row) => [row.content_hash, row.id]));
      const wanted = new Set(chunks.map((chunk) => chunk.contentHash));
      for (const row of existing) {
        if (!wanted.has(row.content_hash)) {
          this.database.db.query("DELETE FROM knowledge_chunks WHERE id = ?").run(row.id);
          removed++;
        }
      }
      for (const chunk of chunks) {
        const id = byHash.get(chunk.contentHash);
        if (id) {
          this.database.db
            .query("UPDATE knowledge_chunks SET path = ?, seq = ? WHERE id = ?")
            .run(chunk.path, chunk.seq, id);
          kept++;
          continue;
        }
        this.database.db
          .query(
            `INSERT INTO knowledge_chunks (id, source_id, path, seq, content, content_hash, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            sourceId,
            chunk.path,
            chunk.seq,
            chunk.content,
            chunk.contentHash,
            now,
          );
        added++;
      }
    });
    run();
    return { added, kept, removed };
  }

  listChunks(sourceId?: string, limit = 500): KnowledgeChunkRecord[] {
    const rows = sourceId
      ? this.database.db
          .query<ChunkRow, [string, number]>(
            "SELECT * FROM knowledge_chunks WHERE source_id = ? ORDER BY seq ASC LIMIT ?",
          )
          .all(sourceId, limit)
      : this.database.db
          .query<ChunkRow, [number]>(
            "SELECT * FROM knowledge_chunks ORDER BY created_at ASC, rowid ASC LIMIT ?",
          )
          .all(limit);
    return rows.map(toChunk);
  }

  countChunks(): number {
    const row = this.database.db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM knowledge_chunks")
      .get();
    return row?.count ?? 0;
  }

  /**
   * Keyword search over chunks. The score is the number of query words found
   * in the chunk text. Case-insensitive; works for Persian text as substring.
   */
  keywordSearch(query: string, options: { limit?: number } = {}): KnowledgeChunkRecord[] {
    const words = tokenize(query);
    if (words.length === 0) return [];
    const limit = Math.max(1, Math.min(options.limit ?? 10, 100));
    const rows = this.database.db
      .query<ChunkRow, [number]>(
        "SELECT * FROM knowledge_chunks ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(2000);
    const scored: Array<{ row: ChunkRow; score: number }> = [];
    for (const row of rows) {
      const text = row.content.toLowerCase();
      let score = 0;
      for (const word of words) if (text.includes(word)) score++;
      if (score > 0)
        scored.push({ row, score: score + Math.min(1, words.length / (words.length + 4)) });
    }
    scored.sort((a, b) => b.score - a.score || b.row.created_at.localeCompare(a.row.created_at));
    return scored.slice(0, limit).map((item) => toChunk(item.row));
  }

  getEmbedding(chunkId: string): KnowledgeEmbeddingRecord | undefined {
    const row = this.database.db
      .query<ChunkEmbeddingRow, [string]>(
        `SELECT c.*, e.model, e.dimensions, e.vector
         FROM knowledge_chunks c JOIN knowledge_embeddings e ON e.chunk_id = c.id
         WHERE c.id = ?`,
      )
      .get(chunkId);
    return row ? toChunkEmbedding(row) : undefined;
  }

  setEmbedding(chunkId: string, model: string, vector: ArrayLike<number>): void {
    const name = model.trim();
    if (name.length === 0) throw new Error("Embedding model name must not be empty.");
    if (vector.length === 0) throw new Error("Embedding vector must not be empty.");
    const values = new Float32Array(vector.length);
    for (let i = 0; i < vector.length; i++) {
      const value = vector[i];
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error("Embedding vector must contain only finite numbers.");
      }
      values[i] = value;
    }
    const blob = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
    this.database.db
      .query(
        `INSERT INTO knowledge_embeddings (chunk_id, model, dimensions, vector, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(chunk_id) DO UPDATE SET
           model = excluded.model,
           dimensions = excluded.dimensions,
           vector = excluded.vector,
           created_at = excluded.created_at`,
      )
      .run(chunkId, name, values.length, blob, new Date().toISOString());
  }

  listChunkEmbeddings(
    model: string,
    limit = 5000,
  ): Array<{ chunk: KnowledgeChunkRecord; embedding: KnowledgeEmbeddingRecord }> {
    const rows = this.database.db
      .query<ChunkEmbeddingRow, [string, number]>(
        `SELECT c.*, e.model, e.dimensions, e.vector
         FROM knowledge_chunks c JOIN knowledge_embeddings e ON e.chunk_id = c.id
         WHERE e.model = ? ORDER BY c.created_at ASC LIMIT ?`,
      )
      .all(model, limit);
    return rows.map((row) => ({ chunk: toChunk(row), embedding: toChunkEmbedding(row) }));
  }

  countEmbeddings(model?: string): number {
    const row = model
      ? this.database.db
          .query<{ count: number }, [string]>(
            "SELECT COUNT(*) AS count FROM knowledge_embeddings WHERE model = ?",
          )
          .get(model)
      : this.database.db
          .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM knowledge_embeddings")
          .get();
    return row?.count ?? 0;
  }

  /** Source metadata for a chunk, used in answer context labels. */
  sourceFor(chunk: KnowledgeChunkRecord): KnowledgeSourceRecord | undefined {
    return this.getSource(chunk.sourceId);
  }

  startRun(): string {
    const id = randomUUID();
    this.database.db
      .query("INSERT INTO learning_runs (id, started_at) VALUES (?, ?)")
      .run(id, new Date().toISOString());
    return id;
  }

  finishRun(
    id: string,
    input: {
      sources: number;
      chunksAdded: number;
      chunksRemoved: number;
      embedded: number;
      error?: string;
    },
  ): void {
    this.database.db
      .query(
        `UPDATE learning_runs
         SET finished_at = ?, sources = ?, chunks_added = ?, chunks_removed = ?, embedded = ?, error = ?
         WHERE id = ?`,
      )
      .run(
        new Date().toISOString(),
        input.sources,
        input.chunksAdded,
        input.chunksRemoved,
        input.embedded,
        input.error ?? null,
        id,
      );
  }

  listRuns(limit = 10): LearningRunRecord[] {
    interface RunRow {
      id: string;
      started_at: string;
      finished_at: string | null;
      sources: number;
      chunks_added: number;
      chunks_removed: number;
      embedded: number;
      error: string | null;
    }
    return this.database.db
      .query<RunRow, [number]>("SELECT * FROM learning_runs ORDER BY started_at DESC LIMIT ?")
      .all(limit)
      .map((row) => ({
        id: row.id,
        startedAt: row.started_at,
        finishedAt: row.finished_at,
        sources: row.sources,
        chunksAdded: row.chunks_added,
        chunksRemoved: row.chunks_removed,
        embedded: row.embedded,
        error: row.error,
      }));
  }
}

/** Normalized hash used to detect unchanged chunks. */
export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length >= 2);
}

function toSource(row: SourceRow): KnowledgeSourceRecord {
  return {
    id: row.id,
    kind: row.kind,
    target: row.target,
    title: row.title,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
  };
}

function toChunk(row: ChunkRow): KnowledgeChunkRecord {
  return {
    id: row.id,
    sourceId: row.source_id,
    path: row.path,
    seq: row.seq,
    content: row.content,
    contentHash: row.content_hash,
    createdAt: row.created_at,
  };
}

function toChunkEmbedding(row: ChunkEmbeddingRow): KnowledgeEmbeddingRecord {
  const copy = new Uint8Array(row.vector.byteLength);
  copy.set(row.vector);
  return {
    chunkId: row.id,
    model: row.model,
    dimensions: row.dimensions,
    vector: new Float32Array(copy.buffer),
    createdAt: row.created_at,
  };
}
