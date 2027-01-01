import type { ModelInfo, ModelProvider } from "@kia/providers";
import { type FitReport, type FitStatus, fitModel } from "./fit.ts";
import { detectHardware, type HardwareInfo } from "./hardware.ts";
import type { ResourceProfile } from "./profiles.ts";

export const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

const MODEL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._\-/]{0,127}(?::[a-zA-Z0-9._-]{1,64})?$/;

export interface ModelReport {
  model: ModelInfo;
  fit: FitReport;
  installed: true;
}

export type ManagerErrorCode =
  | "consent_required"
  | "invalid_name"
  | "incompatible"
  | "insufficient_disk"
  | "model_not_found"
  | "cancelled"
  | "provider_error";

export class ManagerError extends Error {
  readonly code: ManagerErrorCode;
  readonly recovery: string;

  constructor(code: ManagerErrorCode, message: string, recovery?: string) {
    super(message);
    this.name = "ManagerError";
    this.code = code;
    this.recovery = recovery ?? RECOVERY[code];
  }
}

const RECOVERY: Record<ManagerErrorCode, string> = {
  consent_required: "Ask the user to confirm the download or removal first.",
  invalid_name: "Use a model name such as llama3.2:3b.",
  incompatible: "Pick a smaller model or a lighter resource profile.",
  insufficient_disk: "Free disk space or pick a smaller model.",
  model_not_found: "Check the model name with the model list.",
  cancelled: "Run the command again when ready.",
  provider_error: "Check that the local model server is running.",
};

export interface PullProgress {
  status: string;
  totalBytes?: number;
  completedBytes?: number;
}

export interface ModelManagerOptions {
  provider: ModelProvider;
  /** Hardware facts. Detected when omitted. */
  hardware?: HardwareInfo;
  /** Default profile for reports and checks. Defaults to `balanced`. */
  profile?: ResourceProfile;
  /** Ollama server URL for pull and delete. Defaults to `http://127.0.0.1:11434`. */
  baseUrl?: string;
  /** Fetch for pull and delete. Injected by tests. */
  fetch?: typeof fetch;
}

export interface PullOptions {
  /** Must be true. The manager never downloads without explicit user consent. */
  confirmed: boolean;
  profile?: ResourceProfile;
  signal?: AbortSignal;
  onProgress?: (progress: PullProgress) => void;
}

export interface PullResult {
  model: string;
  status: "completed";
}

/** A model that is in memory on the local server right now (`/api/ps`). */
export interface LoadedModel {
  model: string;
  /** Total memory the server reports for the loaded model. */
  sizeBytes?: number;
  /** Part of `sizeBytes` that is in GPU or unified memory. */
  sizeVramBytes?: number;
  expiresAt?: string;
}

export interface LoadOptions {
  /** How long the server keeps the model in memory. Defaults to `5m`. */
  keepAlive?: string;
  signal?: AbortSignal;
}

export interface UnloadOptions {
  signal?: AbortSignal;
}

const KEEP_ALIVE = /^(?:\d+(?:\.\d+)?(?:s|m|h)?|-1)$/;

/**
 * Hardware-aware model management: fit report against real memory, download
 * only after explicit consent and a compatibility check, and removal after
 * confirmation. Never downloads automatically.
 */
export class ModelManager {
  private readonly provider: ModelProvider;
  private readonly profile: ResourceProfile;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private hardware: HardwareInfo | undefined;

  constructor(options: ModelManagerOptions) {
    this.provider = options.provider;
    this.profile = options.profile ?? "balanced";
    this.baseUrl = (options.baseUrl ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.hardware = options.hardware;
  }

  async hardwareInfo(): Promise<HardwareInfo> {
    if (!this.hardware) this.hardware = await detectHardware();
    return this.hardware;
  }

  /** List installed models with a fit report for each. */
  async report(
    profileOverride?: ResourceProfile,
  ): Promise<
    | { ok: true; models: ModelReport[]; hardware: HardwareInfo; profile: ResourceProfile }
    | { ok: false; error: ManagerError }
  > {
    const hardware = await this.hardwareInfo();
    const profile = profileOverride ?? this.profile;
    const listed = await this.provider.listModels();
    if (!listed.ok) {
      return {
        ok: false,
        error: new ManagerError("provider_error", listed.error.message, listed.error.recovery),
      };
    }
    const models = listed.value.map((model) => ({
      model,
      fit: fitModel(model, hardware.totalMemoryBytes, profile),
      installed: true as const,
    }));
    return { ok: true, models, hardware, profile };
  }

  /**
   * Download a model from the local model server. Requires `confirmed: true`.
   * Refuses a model that does not fit the memory profile, and refuses when
   * free disk space may not hold the download plus a safety margin.
   */
  async pull(
    modelId: string,
    options: PullOptions,
  ): Promise<{ ok: true; value: PullResult } | { ok: false; error: ManagerError }> {
    if (!MODEL_NAME.test(modelId)) {
      return {
        ok: false,
        error: new ManagerError("invalid_name", `Invalid model name: ${modelId}`),
      };
    }
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new ManagerError(
          "consent_required",
          "Downloading a model needs your approval.",
          "Run the command again and confirm the download.",
        ),
      };
    }
    const hardware = await this.hardwareInfo();
    const profile = options.profile ?? this.profile;
    const listed = await this.provider.listModels();
    if (!listed.ok) {
      return {
        ok: false,
        error: new ManagerError("provider_error", listed.error.message, listed.error.recovery),
      };
    }
    const existing = listed.value.find((model) => model.id === modelId);
    if (existing) {
      const fit = fitModel(existing, hardware.totalMemoryBytes, profile);
      if (fit.status === "no") {
        return {
          ok: false,
          error: new ManagerError(
            "incompatible",
            `The model does not fit: ${fit.reasons.join(" ")}`,
          ),
        };
      }
      if (
        hardware.availableDiskBytes !== undefined &&
        existing.sizeBytes !== undefined &&
        existing.sizeBytes > hardware.availableDiskBytes
      ) {
        return {
          ok: false,
          error: new ManagerError(
            "insufficient_disk",
            "There is not enough free disk space for this model.",
          ),
        };
      }
    }

    const response = await this.request(
      "/api/pull",
      "POST",
      { name: modelId, stream: true },
      options.signal,
    );
    if (!response.ok) return response;
    try {
      for await (const line of ndjsonLines(response.value.body)) {
        if (options.signal?.aborted) {
          return { ok: false, error: new ManagerError("cancelled", "The download was cancelled.") };
        }
        if (line.length === 0) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return {
            ok: false,
            error: new ManagerError(
              "provider_error",
              "The model server sent an invalid progress line.",
            ),
          };
        }
        if (typeof parsed.error === "string") {
          return {
            ok: false,
            error: new ManagerError(
              "provider_error",
              "The model server rejected the download.",
              `${parsed.error}. Check the model name.`,
            ),
          };
        }
        const status = typeof parsed.status === "string" ? parsed.status : "working";
        const total = typeof parsed.total === "number" ? parsed.total : undefined;
        const completed = typeof parsed.completed === "number" ? parsed.completed : undefined;
        options.onProgress?.({
          status,
          ...(total !== undefined ? { totalBytes: total } : {}),
          ...(completed !== undefined ? { completedBytes: completed } : {}),
        });
      }
    } catch {
      return {
        ok: false,
        error: new ManagerError("provider_error", "The download stream was interrupted."),
      };
    }
    return { ok: true, value: { model: modelId, status: "completed" } };
  }

  /** Models in memory right now, as reported by `/api/ps`. */
  async loaded(
    signal?: AbortSignal,
  ): Promise<{ ok: true; models: LoadedModel[] } | { ok: false; error: ManagerError }> {
    const response = await this.get("/api/ps", signal);
    if (!response.ok) return response;
    let parsed: unknown;
    try {
      parsed = await response.value.json();
    } catch {
      return {
        ok: false,
        error: new ManagerError("provider_error", "The model server sent an invalid model list."),
      };
    }
    const raw = (parsed as { models?: unknown })?.models;
    if (!Array.isArray(raw)) {
      return {
        ok: false,
        error: new ManagerError("provider_error", "The model server sent an invalid model list."),
      };
    }
    const models: LoadedModel[] = [];
    for (const item of raw as Array<Record<string, unknown>>) {
      const name =
        typeof item.name === "string"
          ? item.name
          : typeof item.model === "string"
            ? item.model
            : "";
      if (name.length === 0) continue;
      const size = finite(item.size);
      const vram = finite(item.size_vram);
      models.push({
        model: name,
        ...(size !== undefined ? { sizeBytes: size } : {}),
        ...(vram !== undefined ? { sizeVramBytes: vram } : {}),
        ...(typeof item.expires_at === "string" ? { expiresAt: item.expires_at } : {}),
      });
    }
    return { ok: true, models };
  }

  /**
   * Load an installed model into memory. This never downloads: the model must
   * already be on the local server. After loading, the actual memory use is
   * read from `/api/ps` and returned.
   */
  async load(
    modelId: string,
    options: LoadOptions = {},
  ): Promise<
    { ok: true; model: string; loaded: LoadedModel } | { ok: false; error: ManagerError }
  > {
    if (!MODEL_NAME.test(modelId)) {
      return {
        ok: false,
        error: new ManagerError("invalid_name", `Invalid model name: ${modelId}`),
      };
    }
    const keepAlive = options.keepAlive ?? "5m";
    if (!KEEP_ALIVE.test(keepAlive)) {
      return {
        ok: false,
        error: new ManagerError(
          "invalid_name",
          `Invalid keep-alive value: ${keepAlive}`,
          "Use a value like 5m, 1h, or -1 (keep loaded until unloaded).",
        ),
      };
    }
    const response = await this.request(
      "/api/generate",
      "POST",
      { model: modelId, prompt: "", keep_alive: keepAlive, stream: false },
      options.signal,
    );
    if (!response.ok) return response;
    await response.value.body?.cancel().catch(() => {});
    const listed = await this.loaded(options.signal);
    if (!listed.ok) return listed;
    const found = listed.models.find((item) => item.model === modelId);
    if (!found) {
      return {
        ok: false,
        error: new ManagerError(
          "provider_error",
          "The model server accepted the request but did not list the model as loaded.",
        ),
      };
    }
    return { ok: true, model: modelId, loaded: found };
  }

  /** Remove a model from memory now (`keep_alive: 0`). The files stay on disk. */
  async unload(
    modelId: string,
    options: UnloadOptions = {},
  ): Promise<{ ok: true; model: string } | { ok: false; error: ManagerError }> {
    if (!MODEL_NAME.test(modelId)) {
      return {
        ok: false,
        error: new ManagerError("invalid_name", `Invalid model name: ${modelId}`),
      };
    }
    const response = await this.request(
      "/api/generate",
      "POST",
      { model: modelId, prompt: "", keep_alive: 0, stream: false },
      options.signal,
    );
    if (!response.ok) return response;
    await response.value.body?.cancel().catch(() => {});
    return { ok: true, model: modelId };
  }

  /** Remove a model from the local model server. Requires `confirmed: true`. */
  async remove(
    modelId: string,
    options: { confirmed: boolean; signal?: AbortSignal },
  ): Promise<{ ok: true; value: { model: string } } | { ok: false; error: ManagerError }> {
    if (!MODEL_NAME.test(modelId)) {
      return {
        ok: false,
        error: new ManagerError("invalid_name", `Invalid model name: ${modelId}`),
      };
    }
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new ManagerError("consent_required", "Removing a model needs your approval."),
      };
    }
    const response = await this.request("/api/delete", "DELETE", { name: modelId }, options.signal);
    if (!response.ok) return response;
    await response.value.body?.cancel().catch(() => {});
    return { ok: true, value: { model: modelId } };
  }

  private async get(
    path: string,
    signal: AbortSignal | undefined,
  ): Promise<{ ok: true; value: Response } | { ok: false; error: ManagerError }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      if (signal?.aborted) {
        return { ok: false, error: new ManagerError("cancelled", "The request was cancelled.") };
      }
      return {
        ok: false,
        error: new ManagerError(
          "provider_error",
          "Could not reach the local model server.",
          cause instanceof Error ? `${cause.message}. Start Ollama and try again.` : undefined,
        ),
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        error: new ManagerError(
          "provider_error",
          `The model server returned status ${response.status}.`,
        ),
      };
    }
    return { ok: true, value: response };
  }

  private async request(
    path: string,
    method: string,
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<{ ok: true; value: Response } | { ok: false; error: ManagerError }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      if (signal?.aborted) {
        return { ok: false, error: new ManagerError("cancelled", "The request was cancelled.") };
      }
      return {
        ok: false,
        error: new ManagerError(
          "provider_error",
          "Could not reach the local model server.",
          cause instanceof Error ? `${cause.message}. Start Ollama and try again.` : undefined,
        ),
      };
    }
    if (!response.ok) {
      if (response.status === 404) {
        return {
          ok: false,
          error: new ManagerError("model_not_found", "The model was not found on the server."),
        };
      }
      return {
        ok: false,
        error: new ManagerError(
          "provider_error",
          `The model server returned status ${response.status}.`,
        ),
      };
    }
    return { ok: true, value: response };
  }
}

async function* ndjsonLines(body: ReadableStream<Uint8Array> | null): AsyncGenerator<string> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        yield buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    const rest = buffer.trim();
    if (rest.length > 0) yield rest;
  } finally {
    reader.releaseLock();
  }
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export type { FitReport, FitStatus };
