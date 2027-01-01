import { randomUUID } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export type MemoryCategory =
  "working" | "conversation" | "user" | "project" | "knowledge" | "execution" | "skill";

export const MEMORY_CATEGORIES: readonly MemoryCategory[] = [
  "working",
  "conversation",
  "user",
  "project",
  "knowledge",
  "execution",
  "skill",
];

export type MemorySensitivity = "normal" | "private" | "secret-free";

export interface MemoryRecord {
  id: string;
  category: MemoryCategory;
  content: string;
  source: string;
  confidence: number;
  relevance: number;
  projectId: string | null;
  sensitivity: MemorySensitivity;
  version: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

interface MemoryRow {
  id: string;
  category: MemoryCategory;
  content: string;
  source: string;
  confidence: number;
  relevance: number;
  project_id: string | null;
  sensitivity: MemorySensitivity;
  version: number;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
}

export interface CreateMemoryInput {
  category: MemoryCategory;
  content: string;
  source?: string;
  confidence?: number;
  relevance?: number;
  projectId?: string | null;
  sensitivity?: MemorySensitivity;
  /** ISO date after which the memory is ignored by search and list. */
  expiresAt?: string | null;
}

export interface UpdateMemoryInput {
  content?: string;
  confidence?: number;
  relevance?: number;
  sensitivity?: MemorySensitivity;
  expiresAt?: string | null;
  /** Where the new content came from. Appended to memory_sources. */
  source?: string;
}

export interface MemorySearchOptions {
  category?: MemoryCategory;
  projectId?: string | null;
  limit?: number;
  includeExpired?: boolean;
}

export interface MemoryListOptions {
  category?: MemoryCategory;
  projectId?: string | null;
  limit?: number;
  includeExpired?: boolean;
}

export interface CreateMemoryResult {
  memory: MemoryRecord;
  /** True when an identical memory already existed; the existing one is returned. */
  duplicate: boolean;
}

/**
 * Persistent, model-agnostic memory records with source tracking, versioning,
 * confidence, expiry, and project isolation. Retrieval is keyword based here;
 * semantic retrieval can sit on top of the same records later.
 */
export class MemoryStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  create(input: CreateMemoryInput): CreateMemoryResult {
    const content = input.content.trim();
    if (content.length === 0) throw new Error("Memory content must not be empty.");
    if (!MEMORY_CATEGORIES.includes(input.category)) {
      throw new Error(`Unknown memory category: ${input.category}`);
    }
    const projectId = input.projectId ?? null;
    const existing = this.findDuplicate(input.category, projectId, content);
    if (existing) return { memory: existing, duplicate: true };
    const id = randomUUID();
    const now = new Date().toISOString();
    const source = input.source ?? "";
    const run = this.database.db.transaction(() => {
      this.database.db
        .query(
          `INSERT INTO memories
             (id, category, content, source, confidence, relevance, project_id, sensitivity, version, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          id,
          input.category,
          content,
          source,
          clamp(input.confidence ?? 0.5),
          clamp(input.relevance ?? 0.5),
          projectId,
          input.sensitivity ?? "normal",
          now,
          now,
          input.expiresAt ?? null,
        );
      if (source.length > 0) {
        this.database.db
          .query(
            "INSERT INTO memory_sources (id, memory_id, source, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(randomUUID(), id, source, now);
      }
    });
    run();
    const memory = this.get(id);
    if (!memory) throw new Error("Memory insert failed.");
    return { memory, duplicate: false };
  }

  get(id: string): MemoryRecord | undefined {
    const row = this.database.db
      .query<MemoryRow, [string]>("SELECT * FROM memories WHERE id = ?")
      .get(id);
    return row ? toMemory(row) : undefined;
  }

  /** True when an identical memory (same category, project, and text) exists. */
  has(category: MemoryCategory, content: string, projectId: string | null = null): boolean {
    const needle = normalize(content);
    if (needle.length === 0) return false;
    const rows = this.database.db
      .query<MemoryRow, [string, string | null]>(
        "SELECT * FROM memories WHERE category = ? AND project_id IS ?",
      )
      .all(category, projectId);
    return rows.some((row) => normalize(row.content) === needle);
  }

  update(id: string, input: UpdateMemoryInput): MemoryRecord | undefined {
    const current = this.get(id);
    if (!current) return undefined;
    const content = input.content === undefined ? current.content : input.content.trim();
    if (content.length === 0) throw new Error("Memory content must not be empty.");
    const now = new Date().toISOString();
    const run = this.database.db.transaction(() => {
      this.database.db
        .query(
          `UPDATE memories
           SET content = ?, source = ?, confidence = ?, relevance = ?, sensitivity = ?,
               expires_at = ?, version = version + 1, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          content,
          input.source ?? current.source,
          clamp(input.confidence ?? current.confidence),
          clamp(input.relevance ?? current.relevance),
          input.sensitivity ?? current.sensitivity,
          input.expiresAt === undefined ? current.expiresAt : input.expiresAt,
          now,
          id,
        );
      if (input.source !== undefined && input.source.trim().length > 0) {
        this.database.db
          .query(
            "INSERT INTO memory_sources (id, memory_id, source, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(randomUUID(), id, input.source.trim(), now);
      }
      // The text changed, so any stored embedding is stale. It will be
      // rebuilt by the next memory indexing run.
      if (content !== current.content) {
        this.database.db.query("DELETE FROM memory_embeddings WHERE memory_id = ?").run(id);
      }
    });
    run();
    return this.get(id);
  }

  delete(id: string): boolean {
    const result = this.database.db.query("DELETE FROM memories WHERE id = ?").run(id);
    return result.changes > 0;
  }

  /** Source history for one memory, oldest first. */
  sources(id: string): string[] {
    return this.database.db
      .query<{ source: string }, [string]>(
        "SELECT source FROM memory_sources WHERE memory_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(id)
      .map((row) => row.source);
  }

  list(options: MemoryListOptions = {}): MemoryRecord[] {
    const { where, params } = this.filters(options, options.projectId);
    const limit = clampLimit(options.limit);
    const sql = `SELECT * FROM memories ${where} ORDER BY relevance DESC, updated_at DESC, rowid DESC LIMIT ?`;
    return this.database.db
      .query<MemoryRow, (string | number | null)[]>(sql)
      .all(...params, limit)
      .map(toMemory);
  }

  /**
   * Keyword search. Literal substring match, case-insensitive, ranked by how
   * closely the content matches (exact, prefix, then substring) and relevance.
   */
  search(query: string, options: MemorySearchOptions = {}): MemoryRecord[] {
    const needle = normalize(query);
    if (needle.length === 0) return [];
    const { where, params } = this.filters(options, options.projectId);
    const escaped = query.replace(/[%_\\]/g, (c) => `\\${c}`);
    const sql = `SELECT * FROM memories ${where} ${where ? "AND" : "WHERE"} content LIKE ? ESCAPE '\\'`;
    const rows = this.database.db
      .query<MemoryRow, (string | number | null)[]>(sql)
      .all(...params, `%${escaped}%`);
    const limit = clampLimit(options.limit);
    return rows
      .map((row) => ({ row, score: matchScore(normalize(row.content), needle) }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.row.relevance - a.row.relevance ||
          b.row.updated_at.localeCompare(a.row.updated_at),
      )
      .slice(0, limit)
      .map((item) => toMemory(item.row));
  }

  private findDuplicate(
    category: MemoryCategory,
    projectId: string | null,
    content: string,
  ): MemoryRecord | undefined {
    const needle = normalize(content);
    const rows = this.database.db
      .query<MemoryRow, [string, string | null]>(
        "SELECT * FROM memories WHERE category = ? AND project_id IS ?",
      )
      .all(category, projectId);
    const match = rows.find((row) => normalize(row.content) === needle);
    return match ? toMemory(match) : undefined;
  }

  private filters(
    options: MemoryListOptions,
    projectId: string | null | undefined,
  ): { where: string; params: (string | number | null)[] } {
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];
    if (options.category !== undefined) {
      clauses.push("category = ?");
      params.push(options.category);
    }
    if (projectId !== undefined) {
      clauses.push("project_id IS ?");
      params.push(projectId);
    }
    if (!options.includeExpired) {
      clauses.push("(expires_at IS NULL OR expires_at > ?)");
      params.push(new Date().toISOString());
    }
    return { where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }
}

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function matchScore(content: string, needle: string): number {
  if (content === needle) return 3;
  if (content.startsWith(needle)) return 2;
  return 1;
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function clampLimit(limit: number | undefined): number {
  return Math.max(1, Math.min(limit ?? 20, 200));
}

function toMemory(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    category: row.category,
    content: row.content,
    source: row.source,
    confidence: row.confidence,
    relevance: row.relevance,
    projectId: row.project_id,
    sensitivity: row.sensitivity,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
  };
}
