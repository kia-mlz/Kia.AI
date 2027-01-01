import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { err, ok, type Result } from "@kia/shared";
import {
  type AudioRequest,
  type ImageEditRequest,
  type ImageRequest,
  type ImageUnderstandRequest,
  type MediaArtifact,
  type MediaBackend,
  type MediaCapabilities,
  MediaError,
  type MediaTextResult,
  type VideoRequest,
} from "./types.ts";

export interface FakeMediaBackendOptions {
  /** Capabilities to turn off or on. Video generation is off by default. */
  capabilities?: Partial<MediaCapabilities>;
  /** When false, every action fails with `backend_unavailable`. */
  healthy?: boolean;
}

const DEFAULTS: MediaCapabilities = {
  imageGeneration: true,
  imageEdit: true,
  imageUnderstanding: true,
  audioTranscription: true,
  videoGeneration: false,
};

function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 10);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fakeSvg(label: string, lines: string[]): string {
  const body = lines
    .map(
      (text, index) =>
        `<text x="24" y="${120 + index * 26}" font-family="monospace" font-size="14" fill="#222">${escapeXml(text)}</text>`,
    )
    .join("");
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">`,
    `<rect width="640" height="360" fill="#e8e8e8"/>`,
    `<text x="24" y="48" font-family="sans-serif" font-size="28" font-weight="bold" fill="#b00020">FAKE ${escapeXml(label)}</text>`,
    `<text x="24" y="84" font-family="sans-serif" font-size="14" fill="#444">Test output from FakeMediaBackend. Not a real result.</text>`,
    body,
    `</svg>`,
  ].join("");
}

function checkFile(inputPath: string): Result<string, MediaError> {
  if (inputPath.trim().length === 0) {
    return err(new MediaError({ code: "invalid_input", message: "An input file is required." }));
  }
  if (!existsSync(inputPath)) {
    return err(
      new MediaError({ code: "not_found", message: `Input file not found: ${inputPath}` }),
    );
  }
  try {
    if (!statSync(inputPath).isFile()) {
      return err(
        new MediaError({
          code: "invalid_input",
          message: `Input path is not a file: ${inputPath}`,
        }),
      );
    }
  } catch {
    return err(
      new MediaError({ code: "not_found", message: `Input file cannot be read: ${inputPath}` }),
    );
  }
  return ok(inputPath);
}

/**
 * Deterministic in-memory backend for tests. Its outputs are visibly marked
 * FAKE and must never be treated as real media.
 */
export class FakeMediaBackend implements MediaBackend {
  readonly id = "fake";
  private readonly caps: MediaCapabilities;
  private readonly healthy: boolean;

  constructor(options: FakeMediaBackendOptions = {}) {
    this.caps = { ...DEFAULTS, ...(options.capabilities ?? {}) };
    this.healthy = options.healthy ?? true;
  }

  capabilities(): MediaCapabilities {
    return { ...this.caps };
  }

  async healthCheck(): Promise<Result<{ ok: boolean; detail?: string }, MediaError>> {
    return ok(
      this.healthy ? { ok: true } : { ok: false, detail: "Fake backend is marked as down." },
    );
  }

  async generateImage(request: ImageRequest): Promise<Result<MediaArtifact, MediaError>> {
    if (!this.healthy) return this.down();
    if (!this.caps.imageGeneration) return this.unsupported("Image generation");
    if (request.prompt.trim().length === 0) return this.emptyPrompt();
    return this.writeArtifact(request.outputDir, "image", [request.prompt], request.signal);
  }

  async editImage(request: ImageEditRequest): Promise<Result<MediaArtifact, MediaError>> {
    if (!this.healthy) return this.down();
    if (!this.caps.imageEdit) return this.unsupported("Image edit");
    if (request.instruction.trim().length === 0) return this.emptyPrompt();
    const file = checkFile(request.inputPath);
    if (!file.ok) return file;
    return this.writeArtifact(
      request.outputDir,
      "edit",
      [request.instruction, `from ${basename(file.value)}`],
      request.signal,
    );
  }

  async understandImage(
    request: ImageUnderstandRequest,
  ): Promise<Result<MediaTextResult, MediaError>> {
    if (!this.healthy) return this.down();
    if (!this.caps.imageUnderstanding) return this.unsupported("Image understanding");
    const file = checkFile(request.inputPath);
    if (!file.ok) return file;
    const question = request.question?.trim();
    const text =
      `[fake description] ${basename(file.value)}` +
      (question && question.length > 0 ? ` — answer to "${question}"` : " — described") +
      ". This text comes from FakeMediaBackend, not a real vision model.";
    return ok({ text, backend: this.id });
  }

  async transcribeAudio(request: AudioRequest): Promise<Result<MediaTextResult, MediaError>> {
    if (!this.healthy) return this.down();
    if (!this.caps.audioTranscription) return this.unsupported("Audio transcription");
    const file = checkFile(request.inputPath);
    if (!file.ok) return file;
    return ok({
      text: `[fake transcript] ${basename(file.value)}. This text comes from FakeMediaBackend, not a real speech model.`,
      backend: this.id,
    });
  }

  async generateVideo(request: VideoRequest): Promise<Result<MediaArtifact, MediaError>> {
    if (!this.healthy) return this.down();
    if (!this.caps.videoGeneration) {
      return err(
        new MediaError({
          code: "unsupported",
          message:
            "Video generation is not available on the fake backend. Video generation is disabled by default.",
        }),
      );
    }
    if (request.prompt.trim().length === 0) return this.emptyPrompt();
    return this.writeArtifact(request.outputDir, "video", [request.prompt], request.signal);
  }

  private writeArtifact(
    outputDir: string,
    label: string,
    lines: string[],
    signal: AbortSignal | undefined,
  ): Result<MediaArtifact, MediaError> {
    if (signal?.aborted) {
      return err(new MediaError({ code: "cancelled", message: "The media job was cancelled." }));
    }
    try {
      mkdirSync(outputDir, { recursive: true });
      const name = `fake-${label}-${shortHash(lines.join("\n"))}.svg`;
      const path = join(outputDir, name);
      writeFileSync(path, fakeSvg(label.toUpperCase(), lines), "utf8");
      return ok({ path, mime: "image/svg+xml", backend: this.id });
    } catch (cause) {
      return err(
        new MediaError({
          code: "failed",
          message: "Could not write the fake media file.",
          detail: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
      );
    }
  }

  private down(): Result<never, MediaError> {
    return err(
      new MediaError({
        code: "backend_unavailable",
        message: "The fake media backend is marked as down.",
      }),
    );
  }

  private unsupported(action: string): Result<never, MediaError> {
    return err(
      new MediaError({
        code: "unsupported",
        message: `${action} is not available on the fake backend.`,
      }),
    );
  }

  private emptyPrompt(): Result<never, MediaError> {
    return err(new MediaError({ code: "invalid_input", message: "A prompt is required." }));
  }
}
