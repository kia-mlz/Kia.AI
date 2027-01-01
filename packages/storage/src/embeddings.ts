import type { KiaDatabase } from "./database.ts";

export interface MemoryEmbeddingRecord {
  memoryId: string;
  model: string;
  dimensions: number;
  vector: Float32Array;
  createdAt: string;
}

interface EmbeddingRow {
  memory_id: string;
  model: string;
  dimensions: number;
  vector: Uint8Array;
  created_at: string;
}

/**
 * Stored embedding vectors for memory records, one per memory. The vector is
 * a little-endian Float32 BLOB. A row is removed automatically when its
 * memory is deleted (foreign key cascade), and by `MemoryStore.update` when
 * the memory text changes.
 */
export class MemoryEmbeddingStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  get(memoryId: string): MemoryEmbeddingRecord | undefined {
    const row = this.database.db
      .query<EmbeddingRow, [string]>("SELECT * FROM memory_embeddings WHERE memory_id = ?")
      .get(memoryId);
    return row ? toRecord(row) : undefined;
  }

  /** Save or replace the vector for one memory. */
  set(memoryId: string, model: string, vector: ArrayLike<number>): void {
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
        `INSERT INTO memory_embeddings (memory_id, model, dimensions, vector, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(memory_id) DO UPDATE SET
           model = excluded.model,
           dimensions = excluded.dimensions,
           vector = excluded.vector,
           created_at = excluded.created_at`,
      )
      .run(memoryId, name, values.length, blob, new Date().toISOString());
  }

  delete(memoryId: string): boolean {
    const result = this.database.db
      .query("DELETE FROM memory_embeddings WHERE memory_id = ?")
      .run(memoryId);
    return result.changes > 0;
  }

  deleteAll(): number {
    return this.database.db.query("DELETE FROM memory_embeddings").run().changes;
  }

  count(): number {
    const row = this.database.db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM memory_embeddings")
      .get();
    return row?.count ?? 0;
  }
}

function toRecord(row: EmbeddingRow): MemoryEmbeddingRecord {
  const bytes = row.vector;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    memoryId: row.memory_id,
    model: row.model,
    dimensions: row.dimensions,
    vector: new Float32Array(copy.buffer),
    createdAt: row.created_at,
  };
}
