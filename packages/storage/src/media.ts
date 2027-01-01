import { randomUUID } from "node:crypto";
import type { KiaDatabase } from "./database.ts";

export type MediaJobKind =
  "image_generate" | "image_edit" | "image_understand" | "audio_transcribe" | "video_generate";

export const MEDIA_JOB_KINDS: readonly MediaJobKind[] = [
  "image_generate",
  "image_edit",
  "image_understand",
  "audio_transcribe",
  "video_generate",
];

export type MediaJobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export interface MediaJobRecord {
  id: string;
  kind: MediaJobKind;
  prompt: string;
  inputPath?: string;
  status: MediaJobStatus;
  backend?: string;
  resultPath?: string;
  resultText?: string;
  errorCode?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface CreateMediaJobInput {
  kind: MediaJobKind;
  prompt?: string;
  inputPath?: string;
}

export interface ListMediaJobsOptions {
  status?: MediaJobStatus;
  limit?: number;
}

interface MediaJobRow {
  id: string;
  kind: string;
  prompt: string;
  input_path: string | null;
  status: string;
  backend: string | null;
  result_path: string | null;
  result_text: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function toRecord(row: MediaJobRow): MediaJobRecord {
  return {
    id: row.id,
    kind: row.kind as MediaJobKind,
    prompt: row.prompt,
    ...(row.input_path !== null ? { inputPath: row.input_path } : {}),
    status: row.status as MediaJobStatus,
    ...(row.backend !== null ? { backend: row.backend } : {}),
    ...(row.result_path !== null ? { resultPath: row.result_path } : {}),
    ...(row.result_text !== null ? { resultText: row.result_text } : {}),
    ...(row.error_code !== null ? { errorCode: row.error_code } : {}),
    ...(row.error_message !== null ? { errorMessage: row.error_message } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
    ...(row.finished_at !== null ? { finishedAt: row.finished_at } : {}),
  };
}

/** Persistent queue of media jobs: queued, running, done, failed, or cancelled. */
export class MediaJobStore {
  private readonly database: KiaDatabase;

  constructor(database: KiaDatabase) {
    this.database = database;
  }

  create(input: CreateMediaJobInput): MediaJobRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.database.db
      .query(
        `INSERT INTO media_jobs (id, kind, prompt, input_path, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(id, input.kind, input.prompt ?? "", input.inputPath ?? null, now, now);
    return this.require(id);
  }

  get(id: string): MediaJobRecord | undefined {
    const row = this.database.db
      .query<MediaJobRow, [string]>("SELECT * FROM media_jobs WHERE id = ?")
      .get(id);
    return row ? toRecord(row) : undefined;
  }

  /** Newest first. */
  list(options: ListMediaJobsOptions = {}): MediaJobRecord[] {
    const limit = Math.max(1, Math.min(options.limit ?? 30, 500));
    const rows = options.status
      ? this.database.db
          .query<MediaJobRow, [string, number]>(
            "SELECT * FROM media_jobs WHERE status = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(options.status, limit)
      : this.database.db
          .query<MediaJobRow, [number]>(
            "SELECT * FROM media_jobs ORDER BY created_at DESC, rowid DESC LIMIT ?",
          )
          .all(limit);
    return rows.map(toRecord);
  }

  /** Oldest queued job, or undefined when nothing is waiting. */
  nextQueued(): MediaJobRecord | undefined {
    const row = this.database.db
      .query<MediaJobRow, []>(
        "SELECT * FROM media_jobs WHERE status = 'queued' ORDER BY created_at ASC, rowid ASC LIMIT 1",
      )
      .get();
    return row ? toRecord(row) : undefined;
  }

  markRunning(id: string, backend: string): void {
    const now = new Date().toISOString();
    this.database.db
      .query(
        "UPDATE media_jobs SET status = 'running', backend = ?, started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
      )
      .run(backend, now, now, id);
  }

  markDone(id: string, result: { backend: string; path?: string; text?: string }): MediaJobRecord {
    const now = new Date().toISOString();
    this.database.db
      .query(
        `UPDATE media_jobs
         SET status = 'done', backend = ?, result_path = ?, result_text = ?, finished_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(result.backend, result.path ?? null, result.text ?? null, now, now, id);
    return this.require(id);
  }

  markFailed(id: string, code: string, message: string): MediaJobRecord {
    const now = new Date().toISOString();
    this.database.db
      .query(
        `UPDATE media_jobs
         SET status = 'failed', error_code = ?, error_message = ?, finished_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(code, message, now, now, id);
    return this.require(id);
  }

  /** Cancel a queued job. Returns false when the job is not queued or not found. */
  cancel(id: string): boolean {
    const now = new Date().toISOString();
    const result = this.database.db
      .query(
        "UPDATE media_jobs SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'",
      )
      .run(now, now, id);
    return result.changes > 0;
  }

  /** Move jobs left in `running` (for example after a crash) back to `queued`. */
  requeueRunning(): number {
    const now = new Date().toISOString();
    const result = this.database.db
      .query(
        "UPDATE media_jobs SET status = 'queued', backend = NULL, started_at = NULL, updated_at = ? WHERE status = 'running'",
      )
      .run(now);
    return result.changes;
  }

  private require(id: string): MediaJobRecord {
    const job = this.get(id);
    if (!job) throw new Error(`Media job not found: ${id}`);
    return job;
  }
}
