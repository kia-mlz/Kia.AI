import { err, type Result } from "@kia/shared";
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

const NONE: MediaCapabilities = {
  imageGeneration: false,
  imageEdit: false,
  imageUnderstanding: false,
  audioTranscription: false,
  videoGeneration: false,
};

function unavailable(action: string, reason: string): Result<never, MediaError> {
  return err(
    new MediaError({
      code: "unsupported",
      message: `${action} is not available. ${reason}`,
    }),
  );
}

/**
 * Default backend when no media backend is configured. Every action fails
 * with a clear `unsupported` error. Nothing is simulated here.
 */
export class UnavailableMediaBackend implements MediaBackend {
  readonly id = "none";
  private readonly reason: string;

  constructor(reason = "No media backend is configured.") {
    this.reason = reason;
  }

  capabilities(): MediaCapabilities {
    return { ...NONE };
  }

  async healthCheck(): Promise<Result<{ ok: boolean; detail?: string }, MediaError>> {
    return { ok: true, value: { ok: false, detail: this.reason } };
  }

  async generateImage(_request: ImageRequest): Promise<Result<MediaArtifact, MediaError>> {
    return unavailable("Image generation", this.reason);
  }

  async editImage(_request: ImageEditRequest): Promise<Result<MediaArtifact, MediaError>> {
    return unavailable("Image edit", this.reason);
  }

  async understandImage(
    _request: ImageUnderstandRequest,
  ): Promise<Result<MediaTextResult, MediaError>> {
    return unavailable("Image understanding", this.reason);
  }

  async transcribeAudio(_request: AudioRequest): Promise<Result<MediaTextResult, MediaError>> {
    return unavailable("Audio transcription", this.reason);
  }

  async generateVideo(_request: VideoRequest): Promise<Result<MediaArtifact, MediaError>> {
    return unavailable("Video generation", this.reason);
  }
}
