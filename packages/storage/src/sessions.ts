import { randomUUID } from "node:crypto";
import type { ChatMessage, Role } from "@kia/providers";
import type { KiaDatabase } from "./database.ts";

export interface SessionRecord {
  id: string;
  projectId: string | null;
  title: string;
  model: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: string;
  sessionId: string;
  seq: number;
  role: Role;
  content: string;
  toolCalls?: ChatMessage["toolCalls"];
  toolCallId?: string;
  name?: string;
  createdAt: string;
}

interface SessionRow {
  id: string;
  project_id: string | null;
  title: string;
  model: string | null;
  archived: number;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  session_id: string;
  seq: number;
  role: Role;
  content: string;
  tool_calls: string | null;
  tool_call_id: string | null;
  name: string | null;
  created_at: string;
}

export interface CreateSessionInput {
  title?: string;
  model?: string;
  projectId?: string;
}

export interface ListSessionsOptions {
  projectId?: string;
  includeArchived?: boolean;
  limit?: number;
}

/** Conversations and their messages. */
export class SessionStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  create(input: CreateSessionInput = {}): SessionRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.db
      .query(
        `INSERT INTO sessions (id, project_id, title, model, archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      )
      .run(id, input.projectId ?? null, input.title ?? "", input.model ?? null, now, now);
    return {
      id,
      projectId: input.projectId ?? null,
      title: input.title ?? "",
      model: input.model ?? null,
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  get(id: string): SessionRecord | undefined {
    const row = this.database.db
      .query<SessionRow, [string]>("SELECT * FROM sessions WHERE id = ?")
      .get(id);
    return row ? toSession(row) : undefined;
  }

  list(options: ListSessionsOptions = {}): SessionRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.projectId !== undefined) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (!options.includeArchived) clauses.push("archived = 0");
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const sql = `SELECT * FROM sessions ${where} ORDER BY updated_at DESC, rowid DESC LIMIT ?`;
    params.push(limit);
    return this.database.db
      .query<SessionRow, (string | number)[]>(sql)
      .all(...params)
      .map(toSession);
  }

  rename(id: string, title: string): boolean {
    const result = this.database.db
      .query("UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?")
      .run(title, new Date().toISOString(), id);
    return result.changes > 0;
  }

  setModel(id: string, model: string | null): boolean {
    const result = this.database.db
      .query("UPDATE sessions SET model = ?, updated_at = ? WHERE id = ?")
      .run(model, new Date().toISOString(), id);
    return result.changes > 0;
  }

  setArchived(id: string, archived: boolean): boolean {
    const result = this.database.db
      .query("UPDATE sessions SET archived = ?, updated_at = ? WHERE id = ?")
      .run(archived ? 1 : 0, new Date().toISOString(), id);
    return result.changes > 0;
  }

  delete(id: string): boolean {
    const result = this.database.db.query("DELETE FROM sessions WHERE id = ?").run(id);
    return result.changes > 0;
  }

  /** Append one message. `seq` is assigned inside a transaction. */
  addMessage(sessionId: string, message: ChatMessage): StoredMessage {
    const now = new Date().toISOString();
    const id = randomUUID();
    const insert = this.database.db.query(
      `INSERT INTO messages (id, session_id, seq, role, content, tool_calls, tool_call_id, name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const nextSeq = this.database.db.query<{ next: number }, [string]>(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM messages WHERE session_id = ?",
    );
    const run = this.database.db.transaction(() => {
      const seq = nextSeq.get(sessionId)?.next ?? 1;
      insert.run(
        id,
        sessionId,
        seq,
        message.role,
        message.content,
        message.toolCalls && message.toolCalls.length > 0
          ? JSON.stringify(message.toolCalls)
          : null,
        message.toolCallId ?? null,
        message.name ?? null,
        now,
      );
      this.database.db.query("UPDATE sessions SET updated_at = ? WHERE id = ?").run(now, sessionId);
      return seq;
    });
    const seq = run();
    return {
      id,
      sessionId,
      seq,
      role: message.role,
      content: message.content,
      ...(message.toolCalls && message.toolCalls.length > 0
        ? { toolCalls: message.toolCalls }
        : {}),
      ...(message.toolCallId !== undefined ? { toolCallId: message.toolCallId } : {}),
      ...(message.name !== undefined ? { name: message.name } : {}),
      createdAt: now,
    };
  }

  /** Messages in order. With `limit`, returns the last `limit` messages. */
  listMessages(sessionId: string, options: { limit?: number } = {}): StoredMessage[] {
    if (options.limit !== undefined) {
      const limit = Math.max(1, Math.min(options.limit, 10_000));
      const rows = this.database.db
        .query<MessageRow, [string, number]>(
          "SELECT * FROM (SELECT * FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC",
        )
        .all(sessionId, limit);
      return rows.map(toMessage);
    }
    return this.database.db
      .query<MessageRow, [string]>("SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC")
      .all(sessionId)
      .map(toMessage);
  }

  countMessages(sessionId: string): number {
    const row = this.database.db
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM messages WHERE session_id = ?",
      )
      .get(sessionId);
    return row?.count ?? 0;
  }

  /** Convert stored messages back to provider messages. */
  history(sessionId: string, options: { limit?: number } = {}): ChatMessage[] {
    return this.listMessages(sessionId, options).map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.toolCalls ? { toolCalls: m.toolCalls } : {}),
      ...(m.toolCallId !== undefined ? { toolCallId: m.toolCallId } : {}),
      ...(m.name !== undefined ? { name: m.name } : {}),
    }));
  }

  /** Delete the oldest messages so that at most `keep` remain. Returns deleted count. */
  trimMessages(sessionId: string, keep: number): number {
    const count = this.countMessages(sessionId);
    const excess = count - Math.max(0, keep);
    if (excess <= 0) return 0;
    const run = this.database.db.transaction(() => {
      this.database.db
        .query(
          `DELETE FROM messages WHERE session_id = ? AND seq IN (
             SELECT seq FROM messages WHERE session_id = ? ORDER BY seq ASC LIMIT ?
           )`,
        )
        .run(sessionId, sessionId, excess);
    });
    run();
    return excess;
  }
}

function toSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    model: row.model,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toMessage(row: MessageRow): StoredMessage {
  let toolCalls: ChatMessage["toolCalls"];
  if (row.tool_calls) {
    try {
      toolCalls = JSON.parse(row.tool_calls) as ChatMessage["toolCalls"];
    } catch {
      toolCalls = undefined;
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    role: row.role,
    content: row.content,
    ...(toolCalls ? { toolCalls } : {}),
    ...(row.tool_call_id !== null ? { toolCallId: row.tool_call_id } : {}),
    ...(row.name !== null ? { name: row.name } : {}),
    createdAt: row.created_at,
  };
}
