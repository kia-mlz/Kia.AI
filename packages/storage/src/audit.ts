import { randomUUID } from "node:crypto";
import type { AuditEntry, AuditSink } from "@kia/permissions";
import type { KiaDatabase } from "./database.ts";

interface AuditRow {
  id: string;
  timestamp: string;
  tool: string;
  action: string;
  target: string;
  decision: string;
  code: string;
  reason: string;
  outcome: string;
  duration_ms: number | null;
}

/** SQLite-backed audit sink for the permission engine and the tool registry. */
export class SqliteAuditLog implements AuditSink {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  record(
    entry: Omit<AuditEntry, "id" | "timestamp"> & Partial<Pick<AuditEntry, "id" | "timestamp">>,
  ): void {
    this.database.db
      .query(
        `INSERT INTO audit_logs (id, timestamp, tool, action, target, decision, code, reason, outcome, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id ?? randomUUID(),
        entry.timestamp ?? new Date().toISOString(),
        entry.tool,
        entry.action,
        entry.target,
        entry.decision,
        entry.code,
        entry.reason,
        entry.outcome,
        entry.durationMs ?? null,
      );
  }

  /** Newest first. */
  list(options: { limit?: number } = {}): AuditEntry[] {
    const limit = Math.max(1, Math.min(options.limit ?? 100, 5000));
    return this.database.db
      .query<AuditRow, [number]>(
        "SELECT * FROM audit_logs ORDER BY timestamp DESC, rowid DESC LIMIT ?",
      )
      .all(limit)
      .map((row) => ({
        id: row.id,
        timestamp: row.timestamp,
        tool: row.tool,
        action: row.action as AuditEntry["action"],
        target: row.target,
        decision: row.decision as AuditEntry["decision"],
        code: row.code,
        reason: row.reason,
        outcome: row.outcome as AuditEntry["outcome"],
        ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
      }));
  }

  count(): number {
    const row = this.database.db
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM audit_logs")
      .get();
    return row?.count ?? 0;
  }
}

interface ToolCallRow {
  id: string;
  session_id: string | null;
  tool: string;
  arguments: string;
  outcome: string;
  duration_ms: number | null;
  created_at: string;
}

export interface ToolCallInput {
  sessionId?: string | null;
  tool: string;
  arguments: unknown;
  outcome: string;
  durationMs?: number;
}

export interface ToolCallRecord {
  id: string;
  sessionId: string | null;
  tool: string;
  arguments: string;
  outcome: string;
  durationMs?: number;
  createdAt: string;
}

/** Execution history of model-requested tool calls. */
export class ToolCallStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  record(input: ToolCallInput): ToolCallRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const args = JSON.stringify(input.arguments ?? {});
    this.database.db
      .query(
        "INSERT INTO tool_calls (id, session_id, tool, arguments, outcome, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.sessionId ?? null,
        input.tool,
        args,
        input.outcome,
        input.durationMs ?? null,
        createdAt,
      );
    return {
      id,
      sessionId: input.sessionId ?? null,
      tool: input.tool,
      arguments: args,
      outcome: input.outcome,
      ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
      createdAt,
    };
  }

  list(options: { sessionId?: string; limit?: number } = {}): ToolCallRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 1000));
    const rows = options.sessionId
      ? this.database.db
          .query<ToolCallRow, [string, number]>(
            "SELECT * FROM tool_calls WHERE session_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(options.sessionId, limit)
      : this.database.db
          .query<ToolCallRow, [number]>(
            "SELECT * FROM tool_calls ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(limit);
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      tool: row.tool,
      arguments: row.arguments,
      outcome: row.outcome,
      ...(row.duration_ms !== null ? { durationMs: row.duration_ms } : {}),
      createdAt: row.created_at,
    }));
  }
}
