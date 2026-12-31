import { randomUUID } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export interface CheckpointRecord {
  id: string;
  sessionId: string;
  state: unknown;
  createdAt: string;
}

interface CheckpointRow {
  id: string;
  session_id: string;
  state: string;
  created_at: string;
}

/** Saved agent state per session for recovery after a crash or restart. */
export class CheckpointStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  save(sessionId: string, state: unknown): CheckpointRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.database.db
      .query("INSERT INTO checkpoints (id, session_id, state, created_at) VALUES (?, ?, ?, ?)")
      .run(id, sessionId, JSON.stringify(state ?? null), createdAt);
    return { id, sessionId, state, createdAt };
  }

  latest(sessionId: string): CheckpointRecord | undefined {
    const row = this.database.db
      .query<CheckpointRow, [string]>(
        "SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(sessionId);
    return row ? toCheckpoint(row) : undefined;
  }

  list(sessionId: string, limit = 20): CheckpointRecord[] {
    const capped = Math.max(1, Math.min(limit, 200));
    return this.database.db
      .query<CheckpointRow, [string, number]>(
        "SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
      )
      .all(sessionId, capped)
      .map(toCheckpoint);
  }

  delete(id: string): boolean {
    return this.database.db.query("DELETE FROM checkpoints WHERE id = ?").run(id).changes > 0;
  }
}

function toCheckpoint(row: CheckpointRow): CheckpointRecord {
  let state: unknown = null;
  try {
    state = JSON.parse(row.state);
  } catch {
    state = null;
  }
  return { id: row.id, sessionId: row.session_id, state, createdAt: row.created_at };
}
