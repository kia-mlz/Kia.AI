import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { detectHardware, fitModel, formatBytes } from "@kia/models";
import type { ModelInfo } from "@kia/providers";
import { kiaHome } from "@kia/shared";
import {
  DEFAULT_ENGINE_MODEL,
  ENGINE_MODELS,
  type EngineModelSpec,
  findModelSpec,
  LLAMA_RELEASE,
  modelInfoFor,
  RUNTIME_ASSET,
  RUNTIME_URL,
} from "./catalog.ts";

export type EngineErrorCode =
  | "consent_required"
  | "unknown_model"
  | "not_installed"
  | "already_installed"
  | "incompatible"
  | "insufficient_disk"
  | "unsupported_platform"
  | "download_failed"
  | "extract_failed"
  | "cancelled"
  | "invalid_name";

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  readonly recovery: string;

  constructor(code: EngineErrorCode, message: string, recovery?: string) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.recovery = recovery ?? RECOVERY[code];
  }
}

const RECOVERY: Record<EngineErrorCode, string> = {
  consent_required: "Run the command again with --yes to confirm the download.",
  unknown_model: "Run `kia engine list` to see the available models.",
  not_installed: "Run `kia engine install --yes` first.",
  already_installed: "Use `kia engine remove <model>` first.",
  incompatible: "Pick a smaller model or a lighter resource profile.",
  insufficient_disk: "Free disk space or pick a smaller model.",
  unsupported_platform: "Automatic runtime install supports macOS on Apple Silicon for now.",
  download_failed: "Check the network connection and try again.",
  extract_failed: "Delete the engine folder and try the install again.",
  cancelled: "Run the command again when ready.",
  invalid_name: "Use a model id from `kia engine list`.",
};

export interface EngineProgress {
  status: string;
  totalBytes?: number;
  completedBytes?: number;
}

export interface EnginePaths {
  home: string;
  engineDir: string;
  runtimeDir: string;
  binaryPath: string;
  modelsDir: string;
}

export function enginePaths(home: string = kiaHome()): EnginePaths {
  const engineDir = join(home, "engine");
  const runtimeDir = join(engineDir, `llama-${LLAMA_RELEASE}`);
  return {
    home,
    engineDir,
    runtimeDir,
    binaryPath: join(runtimeDir, "llama-server"),
    modelsDir: join(home, "models"),
  };
}

export interface InstalledModel {
  spec: EngineModelSpec;
  path: string;
  sizeBytes: number;
}

export interface EngineStatus {
  paths: EnginePaths;
  runtimeInstalled: boolean;
  runtimeVersion: string | null;
  models: InstalledModel[];
  availableDiskBytes?: number;
  totalMemoryBytes?: number;
}

/**
 * Turn a `.gguf` file name into a model spec. Catalog files keep their pinned
 * spec. Other GGUF files in the models folder are local fine-tuned or custom
 * models; their id is the file name without the `.gguf` suffix.
 */
function modelSpecForFile(name: string, sizeBytes: number): EngineModelSpec | undefined {
  const catalog = ENGINE_MODELS.find((item) => item.fileName === name);
  if (catalog) return catalog;
  if (!name.toLowerCase().endsWith(".gguf")) return undefined;
  const id = name.slice(0, -5);
  if (id.length === 0) return undefined;
  return {
    id,
    fileName: name,
    url: "",
    sizeBytes,
    family: "custom",
    parameterSize: "custom",
    quantization: "custom",
    contextWindow: 32768,
    supportsTools: true,
    supportsEmbedding: false,
  };
}

export interface EngineManagerOptions {
  home?: string;
  fetch?: typeof fetch;
  /** Injected hardware facts for tests. */
  hardware?: Awaited<ReturnType<typeof detectHardware>>;
  /** Override the runtime detection (for tests). */
  binaryPath?: string;
}

/**
 * Owns the bundled llama.cpp runtime and GGUF model files under `~/.kia`.
 * Downloads happen only after explicit consent and a memory and disk check.
 */
export class EngineManager {
  readonly paths: EnginePaths;
  private readonly fetchImpl: typeof fetch;
  private hardware: Awaited<ReturnType<typeof detectHardware>> | undefined;
  private readonly binaryOverride: string | undefined;

  constructor(options: EngineManagerOptions = {}) {
    this.paths = enginePaths(options.home);
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.hardware = options.hardware;
    this.binaryOverride = options.binaryPath;
  }

  binaryPath(): string {
    return this.binaryOverride ?? this.paths.binaryPath;
  }

  runtimeInstalled(): boolean {
    return existsSync(this.binaryPath());
  }

  async hardwareInfo(): Promise<Awaited<ReturnType<typeof detectHardware>>> {
    if (!this.hardware) this.hardware = await detectHardware();
    return this.hardware;
  }

  installedModels(): InstalledModel[] {
    const dir = this.paths.modelsDir;
    if (!existsSync(dir)) return [];
    const out: InstalledModel[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".gguf")) continue;
      const path = join(dir, name);
      const info = statSync(path);
      if (!info.isFile() || info.size === 0) continue;
      const spec = modelSpecForFile(name, info.size);
      if (!spec) continue;
      out.push({ spec, path, sizeBytes: info.size });
    }
    return out;
  }

  installedModelInfos(): ModelInfo[] {
    return this.installedModels().map((item) => modelInfoFor(item.spec));
  }

  findInstalled(id: string): InstalledModel | undefined {
    const spec = findModelSpec(id);
    const installed = this.installedModels();
    if (spec) return installed.find((item) => item.spec.id === spec.id);
    return installed.find((item) => item.spec.id === id || item.spec.fileName === id);
  }

  async status(): Promise<EngineStatus> {
    const hardware = await this.hardwareInfo();
    return {
      paths: this.paths,
      runtimeInstalled: this.runtimeInstalled(),
      runtimeVersion: this.runtimeInstalled() ? `llama.cpp ${LLAMA_RELEASE}` : null,
      models: this.installedModels(),
      ...(hardware.availableDiskBytes !== undefined
        ? { availableDiskBytes: hardware.availableDiskBytes }
        : {}),
      totalMemoryBytes: hardware.totalMemoryBytes,
    };
  }

  /** Download and unpack the llama.cpp server runtime. Needs `confirmed: true`. */
  async installRuntime(options: {
    confirmed: boolean;
    onProgress?: (progress: EngineProgress) => void;
    signal?: AbortSignal;
  }): Promise<
    { ok: true; binaryPath: string; version: string } | { ok: false; error: EngineError }
  > {
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new EngineError(
          "consent_required",
          "Installing the model runtime downloads files from GitHub and needs your approval.",
        ),
      };
    }
    if (this.runtimeInstalled()) {
      return { ok: true, binaryPath: this.binaryPath(), version: `llama.cpp ${LLAMA_RELEASE}` };
    }
    if (process.platform !== "darwin" || process.arch !== "arm64") {
      return {
        ok: false,
        error: new EngineError(
          "unsupported_platform",
          "Automatic runtime install is only supported on macOS Apple Silicon right now.",
        ),
      };
    }
    mkdirSync(this.paths.engineDir, { recursive: true });
    const archive = join(this.paths.engineDir, RUNTIME_ASSET);
    const download = await this.download(RUNTIME_URL, archive, {
      signal: options.signal,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
    if (!download.ok) return download;
    const listed = Bun.spawnSync(["tar", "-tzf", archive]);
    if (listed.exitCode !== 0) {
      rmSync(archive, { force: true });
      return {
        ok: false,
        error: new EngineError("extract_failed", "The runtime archive is not valid."),
      };
    }
    const entries = new TextDecoder().decode(listed.stdout).split("\n").filter(Boolean);
    for (const entry of entries) {
      if (entry.startsWith("/") || entry.split("/").includes("..")) {
        rmSync(archive, { force: true });
        return {
          ok: false,
          error: new EngineError("extract_failed", "The runtime archive has an unsafe path."),
        };
      }
    }
    const extracted = Bun.spawnSync(["tar", "-xzf", archive, "-C", this.paths.engineDir]);
    rmSync(archive, { force: true });
    if (extracted.exitCode !== 0 || !this.runtimeInstalled()) {
      return {
        ok: false,
        error: new EngineError("extract_failed", "The model runtime could not be unpacked."),
      };
    }
    return { ok: true, binaryPath: this.binaryPath(), version: `llama.cpp ${LLAMA_RELEASE}` };
  }

  /** Download one GGUF model from the curated catalog. Needs `confirmed: true`. */
  async pullModel(
    id: string,
    options: {
      confirmed: boolean;
      profile?: "low" | "balanced" | "high";
      onProgress?: (progress: EngineProgress) => void;
      signal?: AbortSignal;
    },
  ): Promise<{ ok: true; model: string; path: string } | { ok: false; error: EngineError }> {
    const spec = findModelSpec(id);
    if (!spec) {
      return { ok: false, error: new EngineError("unknown_model", `Unknown engine model: ${id}`) };
    }
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new EngineError(
          "consent_required",
          `Downloading ${spec.id} (${formatBytes(spec.sizeBytes)}) needs your approval.`,
        ),
      };
    }
    if (this.findInstalled(spec.id)) {
      return { ok: true, model: spec.id, path: join(this.paths.modelsDir, spec.fileName) };
    }
    const hardware = await this.hardwareInfo();
    const fit = fitModel(
      modelInfoFor(spec),
      hardware.totalMemoryBytes,
      options.profile ?? "balanced",
    );
    if (fit.status === "no") {
      return {
        ok: false,
        error: new EngineError("incompatible", `The model does not fit: ${fit.reasons.join(" ")}`),
      };
    }
    if (
      hardware.availableDiskBytes !== undefined &&
      spec.sizeBytes * 1.1 > hardware.availableDiskBytes
    ) {
      return {
        ok: false,
        error: new EngineError(
          "insufficient_disk",
          `There is not enough free disk space for ${spec.id}.`,
        ),
      };
    }
    mkdirSync(this.paths.modelsDir, { recursive: true });
    const target = join(this.paths.modelsDir, spec.fileName);
    const partial = `${target}.part`;
    const download = await this.download(spec.url, partial, {
      signal: options.signal,
      expectedBytes: spec.sizeBytes,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
    if (!download.ok) {
      rmSync(partial, { force: true });
      return download;
    }
    const size = existsSync(partial) ? statSync(partial).size : 0;
    if (size === 0 || (download.contentLength !== undefined && size !== download.contentLength)) {
      rmSync(partial, { force: true });
      return {
        ok: false,
        error: new EngineError("download_failed", "The model download was incomplete. Try again."),
      };
    }
    renameSync(partial, target);
    return { ok: true, model: spec.id, path: target };
  }

  /** Delete an installed model file. Needs `confirmed: true`. */
  async removeModel(
    id: string,
    options: { confirmed: boolean },
  ): Promise<{ ok: true; model: string } | { ok: false; error: EngineError }> {
    const spec = findModelSpec(id);
    const installed = spec ? this.findInstalled(spec.id) : this.findInstalled(id);
    if (!spec && !installed) {
      return { ok: false, error: new EngineError("unknown_model", `Unknown engine model: ${id}`) };
    }
    const modelId = installed?.spec.id ?? spec?.id ?? id;
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new EngineError("consent_required", `Removing ${modelId} needs your approval.`),
      };
    }
    if (!installed) {
      return { ok: false, error: new EngineError("not_installed", `${modelId} is not installed.`) };
    }
    rmSync(installed.path, { force: true });
    return { ok: true, model: modelId };
  }

  private async download(
    url: string,
    target: string,
    options: {
      onProgress?: (progress: EngineProgress) => void;
      signal?: AbortSignal;
      expectedBytes?: number;
    },
  ): Promise<{ ok: true; contentLength?: number } | { ok: false; error: EngineError }> {
    let response: Response;
    const controller = new AbortController();
    const onCallerAbort = (): void => controller.abort();
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
    try {
      const request = this.fetchImpl(url, { redirect: "follow", signal: controller.signal });
      const first = await Promise.race([
        request.then(
          (value) => ({ kind: "response" as const, value }),
          () => ({ kind: "error" as const }),
        ),
        Bun.sleep(20_000).then(() => ({ kind: "timeout" as const })),
      ]);
      if (first.kind !== "response") {
        controller.abort();
        void request.catch(() => undefined);
        if (options.signal?.aborted) {
          return { ok: false, error: new EngineError("cancelled", "The download was cancelled.") };
        }
        // Some networks stall Bun's fetch on large file hosts. The system curl
        // binary is a common, reliable fallback.
        const fallback = await this.downloadWithCurl(url, target, options);
        if (fallback) return fallback;
        return {
          ok: false,
          error: new EngineError("download_failed", "Could not reach the download server."),
        };
      }
      response = first.value;
    } finally {
      options.signal?.removeEventListener("abort", onCallerAbort);
    }
    if (!response.ok || !response.body) {
      return {
        ok: false,
        error: new EngineError(
          "download_failed",
          `The download server returned status ${response.status}.`,
        ),
      };
    }
    const header = response.headers.get("content-length");
    const total = header ? Number(header) : undefined;
    const totalBytes = total !== undefined && Number.isFinite(total) ? total : undefined;
    let completed = 0;
    const fd = openSync(target, "w");
    const reader = response.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (options.signal?.aborted) {
          await reader.cancel();
          return { ok: false, error: new EngineError("cancelled", "The download was cancelled.") };
        }
        if (value && value.length > 0) {
          writeSync(fd, value);
          completed += value.length;
          options.onProgress?.({
            status: "downloading",
            completedBytes: completed,
            ...(totalBytes !== undefined ? { totalBytes } : {}),
          });
        }
      }
    } catch {
      return {
        ok: false,
        error: new EngineError("download_failed", "The download was interrupted."),
      };
    } finally {
      closeSync(fd);
    }
    return { ok: true, ...(totalBytes !== undefined ? { contentLength: totalBytes } : {}) };
  }

  /**
   * Download through the system curl binary. Used when the built-in fetch
   * stalls or fails on a file host. Returns undefined when curl is missing.
   */
  private async downloadWithCurl(
    url: string,
    target: string,
    options: {
      onProgress?: (progress: EngineProgress) => void;
      signal?: AbortSignal;
      expectedBytes?: number;
    },
  ): Promise<{ ok: true; contentLength?: number } | { ok: false; error: EngineError } | undefined> {
    const curl = Bun.which("curl");
    if (!curl) return undefined;
    const proc = Bun.spawn(
      [
        curl,
        "-L",
        "--fail",
        "--silent",
        "--show-error",
        "--http1.1",
        "--connect-timeout",
        "15",
        "--speed-limit",
        "10000",
        "--speed-time",
        "30",
        "--retry",
        "3",
        "--retry-delay",
        "2",
        "-o",
        target,
        url,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    let stderrText = "";
    if (proc.stderr && typeof proc.stderr !== "string") {
      void (async () => {
        try {
          const reader = proc.stderr.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            stderrText = (stderrText + decoder.decode(value, { stream: true })).slice(-1000);
          }
        } catch {
          // Stream closed.
        }
      })();
    }
    while (true) {
      const step = await Promise.race([
        proc.exited.then((code) => ({ done: true as const, code })),
        Bun.sleep(500).then(() => ({ done: false as const, code: 0 })),
      ]);
      if (options.signal?.aborted) {
        try {
          proc.kill();
        } catch {
          // Already stopped.
        }
        return { ok: false, error: new EngineError("cancelled", "The download was cancelled.") };
      }
      if (step.done) {
        if (step.code !== 0) {
          return {
            ok: false,
            error: new EngineError(
              "download_failed",
              stderrText.trim() ? "The download failed." : "Could not reach the download server.",
            ),
          };
        }
        const size = existsSync(target) ? statSync(target).size : 0;
        if (size === 0 || (options.expectedBytes !== undefined && size !== options.expectedBytes)) {
          return {
            ok: false,
            error: new EngineError(
              "download_failed",
              "The model download was incomplete. Try again.",
            ),
          };
        }
        return {
          ok: true,
          ...(options.expectedBytes !== undefined ? { contentLength: options.expectedBytes } : {}),
        };
      }
      if (options.onProgress && existsSync(target)) {
        options.onProgress({
          status: "downloading",
          completedBytes: statSync(target).size,
          ...(options.expectedBytes !== undefined ? { totalBytes: options.expectedBytes } : {}),
        });
      }
    }
  }
}

export { DEFAULT_ENGINE_MODEL };
