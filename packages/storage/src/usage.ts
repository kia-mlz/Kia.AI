import type { KiaDatabase } from "./database.ts";

export interface UsageEventInput {
  tenantId: string;
  requestId: string;
  /** Gateway endpoint that produced the usage, e.g. `chat.stream` or `embeddings`. */
  endpoint: string;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  /** Override the timestamp. Tests use this. Defaults to now. */
  createdAt?: string;
}

export interface UsageEventRecord {
  id: string;
  tenantId: string;
  requestId: string;
  endpoint: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  createdAt: string;
}

interface UsageRow {
  id: string;
  tenant_id: string;
  request_id: string;
  endpoint: string;
  model: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  created_at: string;
}

function toRecord(row: UsageRow): UsageEventRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    requestId: row.request_id,
    endpoint: row.endpoint,
    model: row.model,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    createdAt: row.created_at,
  };
}

/**
 * Tenant-scoped usage events (tokens per request). The first step of cloud
 * cost accounting: every expensive call records who used what.
 */
export class UsageStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  record(input: UsageEventInput): UsageEventRecord {
    const id = crypto.randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();
    const promptTokens = Math.max(0, Math.trunc(input.promptTokens ?? 0));
    const completionTokens = Math.max(0, Math.trunc(input.completionTokens ?? 0));
    const totalTokens = promptTokens + completionTokens;
    this.database.db
      .query(
        "INSERT INTO usage_events (id, tenant_id, request_id, endpoint, model, prompt_tokens, completion_tokens, total_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.tenantId,
        input.requestId,
        input.endpoint,
        input.model,
        promptTokens,
        completionTokens,
        totalTokens,
        createdAt,
      );
    return {
      id,
      tenantId: input.tenantId,
      requestId: input.requestId,
      endpoint: input.endpoint,
      model: input.model,
      promptTokens,
      completionTokens,
      totalTokens,
      createdAt,
    };
  }

  /** Events for one tenant only. Never returns another tenant's rows. */
  list(tenantId: string, options: { since?: string; limit?: number } = {}): UsageEventRecord[] {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
    const rows = options.since
      ? this.database.db
          .query<UsageRow, [string, string, number]>(
            "SELECT * FROM usage_events WHERE tenant_id = ? AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(tenantId, options.since, limit)
      : this.database.db
          .query<UsageRow, [string, number]>(
            "SELECT * FROM usage_events WHERE tenant_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(tenantId, limit);
    return rows.map(toRecord);
  }

  /** Sum of `total_tokens` for one tenant since an ISO time (inclusive). */
  tokensSince(tenantId: string, since: string): number {
    const row = this.database.db
      .query<{ tokens: number | null }, [string, string]>(
        "SELECT SUM(total_tokens) AS tokens FROM usage_events WHERE tenant_id = ? AND created_at >= ?",
      )
      .get(tenantId, since);
    return row?.tokens ?? 0;
  }
}
