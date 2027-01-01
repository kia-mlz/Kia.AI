import type { Result } from "@kia/shared";

/** What a media backend can do. Capabilities come from the backend, not its name. */
export interface MediaCapabilities {
  imageGeneration: boolean;
  imageEdit: boolean;
  imageUnderstanding: boolean;
  audioTranscription: boolean;
  videoGeneration: boolean;
}

export type MediaCapabilityName = keyof MediaCapabilities;

export type MediaErrorCode =
  "unsupported" | "backend_unavailable" | "invalid_input" | "not_found" | "cancelled" | "failed";

export interface MediaErrorInit {
  code: MediaErrorCode;
  /** Message fit for the user. */
  message: string;
  /** Technical detail for logs. */
  detail?: string;
  retryable?: boolean;
  cause?: unknown;
}

const RECOVERY: Record<MediaErrorCode, string> = {
  unsupported:
    "This media action is not available on the current backend. Configure a local media backend, or use the fake backend for testing: --backend fake.",
  backend_unavailable: "Start the media backend and try again.",
  invalid_input: "Check the prompt, file path, and options and try again.",
  not_found: "Check that the input file exists and try again.",
  cancelled: "The media job was cancelled.",
  failed: "Check the backend logs for details.",
};

/** A media failure with a stable code, a clear message, and a recovery hint. */
export class MediaError extends Error {
  readonly code: MediaErrorCode;
  readonly detail: string | undefined;
  readonly retryable: boolean;
  readonly recovery: string;

  constructor(init: MediaErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "MediaError";
    this.code = init.code;
    this.detail = init.detail;
    this.retryable = init.retryable ?? init.code === "backend_unavailable";
    this.recovery = RECOVERY[init.code];
  }
}

/** Normalize an unknown thrown value into a MediaError. */
export function toMediaError(value: unknown): MediaError {
  if (value instanceof MediaError) return value;
  if (value instanceof Error && (value.name === "AbortError" || value.name === "TimeoutError")) {
    return new MediaError({
      code: value.name === "AbortError" ? "cancelled" : "failed",
      message:
        value.name === "AbortError" ? "The media job was cancelled." : "The media job timed out.",
      cause: value,
    });
  }
  return new MediaError({
    code: "failed",
    message: "The media backend failed.",
    detail: value instanceof Error ? value.message : String(value),
    cause: value,
  });
}

export interface ImageRequest {
  prompt: string;
  /** Folder for the output file. */
  outputDir: string;
  signal?: AbortSignal;
}

export interface ImageEditRequest {
  inputPath: string;
  instruction: string;
  outputDir: string;
  signal?: AbortSignal;
}

export interface ImageUnderstandRequest {
  inputPath: string;
  question?: string;
  signal?: AbortSignal;
}

export interface AudioRequest {
  inputPath: string;
  signal?: AbortSignal;
}

export interface VideoRequest {
  prompt: string;
  outputDir: string;
  signal?: AbortSignal;
}

/** A generated media file on disk. */
export interface MediaArtifact {
  path: string;
  mime: string;
  backend: string;
}

export interface MediaTextResult {
  text: string;
  backend: string;
}

/**
 * The interface every media backend implements. Each method can fail alone
 * with a clear MediaError; a missing capability is `unsupported`.
 */
export interface MediaBackend {
  readonly id: string;
  capabilities(): MediaCapabilities;
  healthCheck(signal?: AbortSignal): Promise<Result<{ ok: boolean; detail?: string }, MediaError>>;
  generateImage(request: ImageRequest): Promise<Result<MediaArtifact, MediaError>>;
  editImage(request: ImageEditRequest): Promise<Result<MediaArtifact, MediaError>>;
  understandImage(request: ImageUnderstandRequest): Promise<Result<MediaTextResult, MediaError>>;
  transcribeAudio(request: AudioRequest): Promise<Result<MediaTextResult, MediaError>>;
  generateVideo(request: VideoRequest): Promise<Result<MediaArtifact, MediaError>>;
}
