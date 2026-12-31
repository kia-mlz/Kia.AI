import { randomUUID } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export interface AppEventRecord {
  id: string;
  type: string;
  payload: unknown;
  createdAt: string;
}

interface AppEventRow {
  id: string;
  type: string;
  payload: string;
  created_at: string;
}

/** Small application event log: agent runs, model changes, failures. */
export class AppEventStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  record(type: string, payload: unknown): AppEventRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.database.db
      .query("INSERT INTO app_events (id, type, payload, created_at) VALUES (?, ?, ?, ?)")
      .run(id, type, JSON.stringify(payload ?? null), createdAt);
    return { id, type, payload, createdAt };
  }

  /** Newest first. */
  list(options: { type?: string; limit?: number } = {}): AppEventRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const rows = options.type
      ? this.database.db
          .query<AppEventRow, [string, number]>(
            "SELECT * FROM app_events WHERE type = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(options.type, limit)
      : this.database.db
          .query<AppEventRow, [number]>(
            "SELECT * FROM app_events ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(limit);
    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      payload: safeParse(row.payload),
      createdAt: row.created_at,
    }));
  }
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
