import { type AuditSink, auditTarget } from "@kia/permissions";
import { artifactsDir } from "@kia/shared";
import type { CreateMediaJobInput, MediaJobRecord, MediaJobStore } from "@kia/storage";
import {
  type MediaArtifact,
  type MediaBackend,
  type MediaError,
  type MediaTextResult,
  toMediaError,
} from "./types.ts";

export interface MediaQueueOptions {
  store: MediaJobStore;
  audit: AuditSink;
  /** Folder for generated files. Defaults to `artifactsDir()` (`~/.kia/artifacts`). */
  outputDir?: string;
}

export interface MediaRunSummary {
  /** Jobs processed in this run. */
  processed: number;
  done: number;
  failed: number;
  /** Newest state of each processed job, in run order. */
  jobs: MediaJobRecord[];
}

type JobOutcome =
  { kind: "artifact"; artifact: MediaArtifact } | { kind: "text"; result: MediaTextResult };

/**
 * Persistent media job queue. Jobs are stored in SQLite and processed one at
 * a time, so media work never blocks chat. Every processed job writes one
 * audit record.
 */
export class MediaQueue {
  private readonly store: MediaJobStore;
  private readonly audit: AuditSink;
  readonly outputDir: string;

  constructor(options: MediaQueueOptions) {
    this.store = options.store;
    this.audit = options.audit;
    this.outputDir = options.outputDir ?? artifactsDir();
  }

  enqueue(input: CreateMediaJobInput): MediaJobRecord {
    return this.store.create(input);
  }

  /** Cancel a job that is still queued. Running or finished jobs do not change. */
  cancel(id: string): boolean {
    return this.store.cancel(id);
  }

  /** Put jobs left in `running` after a crash back in the queue. */
  requeueRunning(): number {
    return this.store.requeueRunning();
  }

  /** Process the oldest queued job. Returns the updated job, or undefined when the queue is empty. */
  async runNext(
    backend: MediaBackend,
    options: { signal?: AbortSignal } = {},
  ): Promise<MediaJobRecord | undefined> {
    if (options.signal?.aborted) return undefined;
    const job = this.store.nextQueued();
    if (!job) return undefined;
    const startedAt = Date.now();
    this.store.markRunning(job.id, backend.id);
    const result = await this.execute(backend, job, options.signal);
    let updated: MediaJobRecord | undefined;
    if (result.ok) {
      const value = result.value;
      updated = this.store.markDone(job.id, {
        backend: backend.id,
        ...(value.kind === "artifact"
          ? { path: value.artifact.path }
          : { text: value.result.text }),
      });
    } else {
      updated = this.store.markFailed(job.id, result.error.code, result.error.message);
    }
    this.audit.record({
      tool: "media",
      action: actionFor(job.kind),
      target: auditTarget(job.prompt || job.inputPath || job.id),
      decision: "allow",
      code: "media_job",
      reason: `media job ${job.id} (${job.kind}) on backend ${backend.id}`,
      outcome: result.ok ? "ok" : "error",
      durationMs: Date.now() - startedAt,
    });
    return updated ?? job;
  }

  /** Process queued jobs until the queue is empty or the signal is aborted. */
  async runAll(
    backend: MediaBackend,
    options: { signal?: AbortSignal } = {},
  ): Promise<MediaRunSummary> {
    const jobs: MediaJobRecord[] = [];
    while (!options.signal?.aborted) {
      const job = await this.runNext(backend, options);
      if (!job) break;
      jobs.push(job);
    }
    return {
      processed: jobs.length,
      done: jobs.filter((job) => job.status === "done").length,
      failed: jobs.filter((job) => job.status === "failed").length,
      jobs,
    };
  }

  private async execute(
    backend: MediaBackend,
    job: MediaJobRecord,
    signal: AbortSignal | undefined,
  ): Promise<{ ok: true; value: JobOutcome } | { ok: false; error: MediaError }> {
    try {
      const options = signal ? { signal } : {};
      switch (job.kind) {
        case "image_generate": {
          const result = await backend.generateImage({
            prompt: job.prompt,
            outputDir: this.outputDir,
            ...options,
          });
          return result.ok
            ? { ok: true, value: { kind: "artifact", artifact: result.value } }
            : result;
        }
        case "image_edit": {
          const result = await backend.editImage({
            inputPath: job.inputPath ?? "",
            instruction: job.prompt,
            outputDir: this.outputDir,
            ...options,
          });
          return result.ok
            ? { ok: true, value: { kind: "artifact", artifact: result.value } }
            : result;
        }
        case "image_understand": {
          const result = await backend.understandImage({
            inputPath: job.inputPath ?? "",
            ...(job.prompt.length > 0 ? { question: job.prompt } : {}),
            ...options,
          });
          return result.ok ? { ok: true, value: { kind: "text", result: result.value } } : result;
        }
        case "audio_transcribe": {
          const result = await backend.transcribeAudio({
            inputPath: job.inputPath ?? "",
            ...options,
          });
          return result.ok ? { ok: true, value: { kind: "text", result: result.value } } : result;
        }
        case "video_generate": {
          const result = await backend.generateVideo({
            prompt: job.prompt,
            outputDir: this.outputDir,
            ...options,
          });
          return result.ok
            ? { ok: true, value: { kind: "artifact", artifact: result.value } }
            : result;
        }
        default:
          return {
            ok: false,
            error: toMediaError(new Error(`Unknown media job kind: ${String(job.kind)}`)),
          };
      }
    } catch (cause) {
      return { ok: false, error: toMediaError(cause) };
    }
  }
}

function actionFor(kind: MediaJobRecord["kind"]): "read" | "write" {
  return kind === "image_understand" || kind === "audio_transcribe" ? "read" : "write";
}
