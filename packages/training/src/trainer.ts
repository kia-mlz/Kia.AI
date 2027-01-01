import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { enginePaths, LLAMA_RELEASE } from "@kia/engine";
import { kiaHome } from "@kia/shared";
import { convertExport, type DatasetFormat, parseExportJsonl, writeMlxData } from "./dataset.ts";
import { TrainerError } from "./errors.ts";

/** Default MLX base for LoRA training. QLoRA on a 4-bit model fits most Macs. */
export const DEFAULT_TRAIN_BASE = "mlx-community/Qwen2.5-3B-Instruct-4bit";

/** Short names accepted by `--base`, mapped to MLX-ready Hugging Face repos. */
export const TRAIN_BASE_ALIASES: Record<string, string> = {
  "qwen2.5-3b-instruct": "mlx-community/Qwen2.5-3B-Instruct-4bit",
  "qwen2.5-1.5b-instruct": "mlx-community/Qwen2.5-1.5B-Instruct-4bit",
  "qwen2.5-0.5b-instruct": "mlx-community/Qwen2.5-0.5B-Instruct-4bit",
};

export function resolveBaseModel(name?: string): string {
  const trimmed = name?.trim();
  if (!trimmed) return TRAIN_BASE_ALIASES["qwen2.5-3b-instruct"] ?? DEFAULT_TRAIN_BASE;
  return TRAIN_BASE_ALIASES[trimmed] ?? trimmed;
}

export type TrainPrecision = "f16" | "q4_k_m" | "q8_0";

export type RunStatus = "prepared" | "training" | "trained" | "failed" | "fused";

export interface TrainingRun {
  id: string;
  createdAt: string;
  updatedAt: string;
  exportFile: string;
  format: DatasetFormat;
  baseModel: string;
  iters: number;
  batchSize: number;
  numLayers: number;
  maskPrompt: boolean;
  rows: { train: number; valid: number; skipped: number };
  status: RunStatus;
  dataDir: string;
  adapterPath: string;
  fusedDir: string;
  ggufPath?: string;
  modelId?: string;
  error?: string;
}

export interface TrainerPaths {
  home: string;
  trainerDir: string;
  venvDir: string;
  venvPython: string;
  llamaDir: string;
  converterPath: string;
  trainingDir: string;
}

export function trainerPaths(home: string = kiaHome()): TrainerPaths {
  const trainerDir = join(home, "trainer");
  const venvDir = join(trainerDir, "venv");
  const llamaDir = join(trainerDir, "llama.cpp");
  return {
    home,
    trainerDir,
    venvDir,
    venvPython: join(venvDir, "bin", "python"),
    llamaDir,
    converterPath: join(llamaDir, "convert_hf_to_gguf.py"),
    trainingDir: join(home, "training"),
  };
}

export interface TrainerStatus {
  platformSupported: boolean;
  uv: string | null;
  python3: string | null;
  venv: boolean;
  mlxLmVersion: string | null;
  ggufTools: boolean;
  ready: boolean;
  trainingDir: string;
}

export interface RunOutput {
  ok: true;
  run: TrainingRun;
}
export interface RunFailure {
  ok: false;
  error: TrainerError;
}
export type RunResult = RunOutput | RunFailure;

export interface SetupResult {
  ok: true;
  status: TrainerStatus;
  warnings: string[];
}

export interface FuseResult {
  ok: true;
  run: TrainingRun;
  fusedDir: string;
  ggufPath?: string;
  modelId?: string;
}

interface ProcessStream {
  getReader(): {
    read(): Promise<{ value?: Uint8Array; done: boolean }>;
  };
}

interface ProcessLike {
  stdout?: ProcessStream | number | undefined;
  stderr?: ProcessStream | number | undefined;
  exited: Promise<number>;
  kill?: () => void;
}

export type SpawnLike = (
  command: string[],
  options: { cwd?: string; stdout: "pipe"; stderr: "pipe" },
) => ProcessLike;

export interface TrainerOptions {
  home?: string;
  /** Override the trainer Python executable (tests or a custom install). */
  pythonPath?: string;
  /** Override the uv executable path (tests). */
  uvPath?: string;
  /** Override the git executable path (tests). */
  gitPath?: string;
  /** Override process creation (tests). */
  spawn?: SpawnLike;
  /** Override platform detection (tests). */
  platform?: { platform: string; arch: string };
}

interface ProcessResult {
  code: number;
  tail: string;
  aborted: boolean;
}

function defaultSpawn(
  command: string[],
  options: { cwd?: string; stdout: "pipe"; stderr: "pipe" },
): ProcessLike {
  const proc = Bun.spawn(command, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    stdout: options.stdout,
    stderr: options.stderr,
  });
  return proc as unknown as ProcessLike;
}

function sanitizeName(value: string): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 40) : "run";
}

function timestampId(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
}

function modelIdFor(baseModel: string, runId: string): string {
  const last = basename(baseModel).toLowerCase();
  const prefix = last.includes("qwen2.5-3b-instruct")
    ? "qwen2.5-3b-instruct"
    : last.includes("qwen2.5-1.5b-instruct")
      ? "qwen2.5-1.5b-instruct"
      : last.includes("qwen2.5-0.5b-instruct")
        ? "qwen2.5-0.5b-instruct"
        : sanitizeName(last.replace(/-4bit|-8bit|-mlx/g, ""));
  return `${prefix}-ft-${runId}`;
}

export class Trainer {
  readonly paths: TrainerPaths;
  private readonly python: string;
  private readonly uvPath: string | null;
  private readonly gitPath: string | null;
  private readonly spawnImpl: SpawnLike;
  private readonly platform: { platform: string; arch: string };

  constructor(options: TrainerOptions = {}) {
    this.paths = trainerPaths(options.home);
    this.python = options.pythonPath ?? this.paths.venvPython;
    this.uvPath = options.uvPath ?? Bun.which("uv");
    this.gitPath = options.gitPath ?? Bun.which("git");
    this.spawnImpl = options.spawn ?? defaultSpawn;
    this.platform = options.platform ?? { platform: process.platform, arch: process.arch };
  }

  private get quantizeBinary(): string {
    return join(enginePaths(this.paths.home).runtimeDir, "llama-quantize");
  }

  private get platformSupported(): boolean {
    return this.platform.platform === "darwin" && this.platform.arch === "arm64";
  }

  async status(): Promise<TrainerStatus> {
    const venv = existsSync(this.python);
    let mlxLmVersion: string | null = null;
    if (venv) {
      const result = await this.runCapture([
        this.python,
        "-c",
        "import mlx_lm; print(getattr(mlx_lm, '__version__', 'unknown'))",
      ]);
      if (result.code === 0) mlxLmVersion = result.tail.trim().split("\n").at(-1) ?? null;
    }
    const ggufTools = existsSync(this.paths.converterPath);
    return {
      platformSupported: this.platformSupported,
      uv: this.uvPath,
      python3: Bun.which("python3"),
      venv,
      mlxLmVersion,
      ggufTools,
      ready: this.platformSupported && venv && mlxLmVersion !== null,
      trainingDir: this.paths.trainingDir,
    };
  }

  private async runCapture(
    command: string[],
    cwd?: string,
  ): Promise<{ code: number; tail: string }> {
    const proc = this.spawnImpl(command, {
      ...(cwd ? { cwd } : {}),
      stdout: "pipe",
      stderr: "pipe",
    });
    let tail = "";
    const pump = async (stream: ProcessStream | number | undefined): Promise<void> => {
      if (!stream || typeof stream === "number") return;
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) tail = (tail + decoder.decode(value, { stream: true })).slice(-4000);
        }
      } catch {
        // Stream closed.
      }
    };
    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    const code = await proc.exited;
    return { code, tail: tail.trim() };
  }

  private async runStreaming(
    command: string[],
    options: { cwd?: string; onOutput?: (line: string) => void; signal?: AbortSignal },
  ): Promise<ProcessResult> {
    const proc = this.spawnImpl(command, {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      stdout: "pipe",
      stderr: "pipe",
    });
    const onAbort = (): void => {
      try {
        proc.kill?.();
      } catch {
        // Already stopped.
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    let tail = "";
    const sink = (line: string): void => {
      tail = `${tail}\n${line}`.slice(-3000);
      options.onOutput?.(line);
    };
    const pump = async (stream: ProcessStream | number | undefined): Promise<void> => {
      if (!stream || typeof stream === "number") return;
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value) continue;
          buffer += decoder.decode(value, { stream: true });
          let index = buffer.indexOf("\n");
          while (index >= 0) {
            sink(buffer.slice(0, index).replace(/\r$/, ""));
            buffer = buffer.slice(index + 1);
            index = buffer.indexOf("\n");
          }
        }
        if (buffer.trim().length > 0) sink(buffer.replace(/\r$/, ""));
      } catch {
        // Stream closed.
      }
    };
    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    const code = await proc.exited;
    options.signal?.removeEventListener("abort", onAbort);
    return { code, tail: tail.trim(), aborted: options.signal?.aborted === true };
  }

  /**
   * Create a private trainer environment under `~/.kia/trainer`: a Python
   * virtual environment with `mlx-lm[train]`, and (unless `withGguf` is false)
   * a shallow clone of the pinned llama.cpp release with the GGUF converter
   * requirements. Needs `confirmed: true` because it downloads from the internet.
   */
  async setup(options: {
    confirmed: boolean;
    withGguf?: boolean;
    onOutput?: (line: string) => void;
    signal?: AbortSignal;
  }): Promise<SetupResult | RunFailure> {
    if (options.confirmed !== true) {
      return {
        ok: false,
        error: new TrainerError(
          "consent_required",
          "Installing the MLX trainer downloads Python packages (and LLM tools) from the internet and needs your approval.",
        ),
      };
    }
    if (!this.platformSupported) {
      return {
        ok: false,
        error: new TrainerError(
          "unsupported_platform",
          "The MLX fine-tune path only supports macOS on Apple Silicon right now.",
        ),
      };
    }
    mkdirSync(this.paths.trainerDir, { recursive: true });
    const warnings: string[] = [];
    if (!existsSync(this.python)) {
      const create = this.uvPath
        ? [this.uvPath, "venv", this.paths.venvDir]
        : [Bun.which("python3") ?? "python3", "-m", "venv", this.paths.venvDir];
      const created = await this.runStreaming(create, {
        ...(options.onOutput ? { onOutput: options.onOutput } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (created.code !== 0 || !existsSync(this.python)) {
        return {
          ok: false,
          error: new TrainerError(
            "process_failed",
            "Could not create the trainer Python environment.",
            created.tail || undefined,
          ),
        };
      }
    }
    const current = await this.status();
    if (current.mlxLmVersion === null) {
      const install = this.uvPath
        ? [this.uvPath, "pip", "install", "--python", this.python, "mlx-lm[train]"]
        : [this.python, "-m", "pip", "install", "mlx-lm[train]"];
      if (!this.uvPath) {
        await this.runStreaming([this.python, "-m", "pip", "install", "--upgrade", "pip"], {
          ...(options.onOutput ? { onOutput: options.onOutput } : {}),
        });
      }
      const installed = await this.runStreaming(install, {
        ...(options.onOutput ? { onOutput: options.onOutput } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (installed.code !== 0) {
        return {
          ok: false,
          error: new TrainerError(
            "process_failed",
            "Could not install mlx-lm in the trainer environment.",
            installed.tail || undefined,
          ),
        };
      }
    }
    if (options.withGguf !== false && !existsSync(this.paths.converterPath)) {
      if (!this.gitPath) {
        warnings.push("git was not found; GGUF conversion tools were skipped.");
      } else {
        rmSync(this.paths.llamaDir, { recursive: true, force: true });
        const cloned = await this.runStreaming(
          [
            this.gitPath,
            "clone",
            "--depth",
            "1",
            "--branch",
            LLAMA_RELEASE,
            "https://github.com/ggml-org/llama.cpp.git",
            this.paths.llamaDir,
          ],
          {
            ...(options.onOutput ? { onOutput: options.onOutput } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          },
        );
        if (cloned.code !== 0 || !existsSync(this.paths.converterPath)) {
          warnings.push(
            "llama.cpp GGUF converter could not be downloaded; fuse will need --no-gguf.",
          );
        } else {
          const requirements = join(
            this.paths.llamaDir,
            "requirements",
            "requirements-convert_hf_to_gguf.txt",
          );
          const installTools = this.uvPath
            ? [this.uvPath, "pip", "install", "--python", this.python, "-r", requirements]
            : [this.python, "-m", "pip", "install", "-r", requirements];
          const prepared = await this.runStreaming(installTools, {
            cwd: this.paths.llamaDir,
            ...(options.onOutput ? { onOutput: options.onOutput } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
          });
          if (prepared.code !== 0) {
            warnings.push(
              "GGUF converter requirements could not be installed; fuse will need --no-gguf.",
            );
          }
        }
      }
    }
    return { ok: true, status: await this.status(), warnings };
  }

  /** Convert a `kia learn export` JSONL file into a run folder with MLX data. */
  prepare(
    exportFile: string,
    options: { name?: string; format?: DatasetFormat; validRatio?: number; seed?: number } = {},
  ): RunResult {
    try {
      if (!existsSync(exportFile)) {
        throw new TrainerError("missing_dataset", `The export file was not found: ${exportFile}`);
      }
      const content = readFileSync(exportFile, "utf8");
      const parsed = parseExportJsonl(content);
      const split = convertExport(parsed.records, {
        ...(options.format ? { format: options.format } : {}),
        ...(options.validRatio !== undefined ? { validRatio: options.validRatio } : {}),
        ...(options.seed !== undefined ? { seed: options.seed } : {}),
      });
      split.skipped += parsed.skipped;
      const baseName = options.name?.trim() ? sanitizeName(options.name) : `ft-${timestampId()}`;
      let runId = baseName;
      let suffix = 2;
      while (existsSync(join(this.paths.trainingDir, runId))) {
        runId = `${baseName}-${suffix}`;
        suffix++;
      }
      const runDir = join(this.paths.trainingDir, runId);
      const dataDir = join(runDir, "data");
      writeMlxData(dataDir, split);
      const now = new Date().toISOString();
      const run: TrainingRun = {
        id: runId,
        createdAt: now,
        updatedAt: now,
        exportFile,
        format: split.format,
        baseModel: resolveBaseModel(),
        iters: 200,
        batchSize: 1,
        numLayers: 8,
        maskPrompt: false,
        rows: { train: split.train, valid: split.valid, skipped: split.skipped },
        status: "prepared",
        dataDir,
        adapterPath: join(runDir, "adapters"),
        fusedDir: join(runDir, "fused"),
      };
      this.saveRun(run);
      return { ok: true, run };
    } catch (cause) {
      return { ok: false, error: this.toError(cause, "invalid_dataset") };
    }
  }

  private toError(cause: unknown, fallback: "invalid_dataset" | "invalid_run"): TrainerError {
    if (cause instanceof TrainerError) return cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    return new TrainerError(fallback, message);
  }

  private runDir(runId: string): string {
    return join(this.paths.trainingDir, runId);
  }

  private saveRun(run: TrainingRun): void {
    const dir = this.runDir(run.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "run.json"), `${JSON.stringify(run, null, 2)}\n`, "utf8");
  }

  getRun(runId: string): TrainingRun | undefined {
    const file = join(this.runDir(runId), "run.json");
    if (!existsSync(file)) return undefined;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as Partial<TrainingRun>;
      if (typeof data.id !== "string" || typeof data.baseModel !== "string") return undefined;
      return data as TrainingRun;
    } catch {
      return undefined;
    }
  }

  list(): TrainingRun[] {
    if (!existsSync(this.paths.trainingDir)) return [];
    const runs: TrainingRun[] = [];
    for (const name of readdirSync(this.paths.trainingDir)) {
      const run = this.getRun(name);
      if (run) runs.push(run);
    }
    return runs.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  /**
   * Train a LoRA adapter with `mlx_lm.lora` on a prepared run or a fresh
   * export file. The base model may be downloaded by mlx-lm on first use.
   */
  async start(options: {
    runId?: string;
    exportFile?: string;
    format?: DatasetFormat;
    name?: string;
    base?: string;
    iters?: number;
    batchSize?: number;
    numLayers?: number;
    maskPrompt?: boolean;
    resume?: boolean;
    onOutput?: (line: string) => void;
    signal?: AbortSignal;
  }): Promise<{ ok: boolean; runId?: string; run?: TrainingRun; error?: TrainerError }> {
    let run: TrainingRun | undefined;
    if (options.exportFile) {
      const prepared = this.prepare(options.exportFile, {
        ...(options.name ? { name: options.name } : {}),
        ...(options.format ? { format: options.format } : {}),
      });
      if (!prepared.ok) return { ok: false, error: prepared.error };
      run = prepared.run;
    } else if (options.runId) {
      run = this.getRun(options.runId);
      if (!run) {
        return {
          ok: false,
          error: new TrainerError("invalid_run", `Fine-tune run not found: ${options.runId}`),
        };
      }
    } else {
      return {
        ok: false,
        error: new TrainerError(
          "invalid_run",
          "Pass a JSONL export file or a run id.",
          "Usage: kia train start <export.jsonl|run-id> [--yes]",
        ),
      };
    }
    const status = await this.status();
    if (!status.ready) {
      return {
        ok: false,
        runId: run.id,
        error: new TrainerError(
          status.platformSupported ? "not_installed" : "unsupported_platform",
          status.platformSupported
            ? "The MLX trainer is not installed yet."
            : "The MLX fine-tune path only supports macOS on Apple Silicon right now.",
        ),
      };
    }
    const base = options.base?.trim()
      ? resolveBaseModel(options.base)
      : (TRAIN_BASE_ALIASES[run.baseModel] ?? run.baseModel);
    const iters = Math.max(1, Math.floor(options.iters ?? run.iters ?? 200));
    const batchSize = Math.max(1, Math.floor(options.batchSize ?? run.batchSize ?? 1));
    const numLayers = Math.max(1, Math.floor(options.numLayers ?? run.numLayers ?? 8));
    const maskPrompt = options.maskPrompt ?? run.maskPrompt ?? false;
    const adapterFile = join(run.adapterPath, "adapters.safetensors");
    const resume = options.resume === true && existsSync(adapterFile);
    const command = [
      this.python,
      "-m",
      "mlx_lm.lora",
      "--model",
      base,
      "--train",
      "--data",
      run.dataDir,
      "--adapter-path",
      run.adapterPath,
      "--iters",
      String(iters),
      "--batch-size",
      String(batchSize),
      "--num-layers",
      String(numLayers),
      ...(maskPrompt ? ["--mask-prompt"] : []),
      ...(resume ? ["--resume-adapter-file", adapterFile] : []),
    ];
    mkdirSync(run.adapterPath, { recursive: true });
    run = {
      ...run,
      baseModel: base,
      iters,
      batchSize,
      numLayers,
      maskPrompt,
      status: "training",
      updatedAt: new Date().toISOString(),
    };
    delete run.error;
    this.saveRun(run);
    const logPath = join(this.runDir(run.id), "train.log");
    const log = (text: string): void => {
      try {
        appendFileSync(logPath, `${text}\n`, "utf8");
      } catch {
        // Logging must never stop training.
      }
    };
    log(`$ ${command.join(" ")}`);
    const result = await this.runStreaming(command, {
      cwd: this.runDir(run.id),
      onOutput: (text) => {
        log(text);
        options.onOutput?.(text);
      },
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const adapterReady = existsSync(adapterFile);
    const ok = result.code === 0 && adapterReady && !result.aborted;
    const error = ok
      ? undefined
      : result.aborted
        ? "Training was cancelled."
        : result.code !== 0
          ? "mlx_lm.lora failed."
          : "Training finished without an adapter file (is the dataset valid?).";
    run = { ...run, status: ok ? "trained" : "failed", updatedAt: new Date().toISOString() };
    if (error) run.error = error;
    else delete run.error;
    this.saveRun(run);
    if (ok) return { ok: true, runId: run.id, run };
    return {
      ok: false,
      runId: run.id,
      run,
      error: new TrainerError(
        result.aborted ? "cancelled" : "process_failed",
        error ?? "Training failed.",
        result.tail || undefined,
      ),
    };
  }

  /**
   * Merge a trained adapter into the base model. With `gguf` (default true),
   * convert the fused weights to GGUF with llama.cpp and optionally quantize
   * and copy the file into Kia's models folder (`install`).
   */
  async fuse(
    runId: string,
    options: {
      gguf?: boolean;
      precision?: TrainPrecision;
      install?: boolean;
      onOutput?: (line: string) => void;
      signal?: AbortSignal;
    } = {},
  ): Promise<FuseResult | RunFailure> {
    const run = this.getRun(runId);
    if (!run) {
      return {
        ok: false,
        error: new TrainerError("invalid_run", `Fine-tune run not found: ${runId}`),
      };
    }
    const adapterFile = join(run.adapterPath, "adapters.safetensors");
    if (!existsSync(adapterFile)) {
      return {
        ok: false,
        error: new TrainerError(
          "invalid_run",
          `Run ${runId} has no trained adapter yet. Train it with: kia train start ${runId} --yes`,
        ),
      };
    }
    const status = await this.status();
    if (!status.ready) {
      return {
        ok: false,
        error: new TrainerError(
          status.platformSupported ? "not_installed" : "unsupported_platform",
          status.platformSupported
            ? "The MLX trainer is not installed yet."
            : "The MLX fine-tune path only supports macOS on Apple Silicon right now.",
        ),
      };
    }
    const output = (options.onOutput ?? (() => undefined)) as (line: string) => void;
    mkdirSync(run.fusedDir, { recursive: true });
    const fuseCommand = [
      this.python,
      "-m",
      "mlx_lm.fuse",
      "--model",
      run.baseModel,
      "--adapter-path",
      run.adapterPath,
      "--save-path",
      run.fusedDir,
      "--dequantize",
    ];
    output(`$ ${fuseCommand.join(" ")}`);
    const fused = await this.runStreaming(fuseCommand, {
      cwd: this.runDir(run.id),
      onOutput: output,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (fused.code !== 0 || fused.aborted) {
      return {
        ok: false,
        error: new TrainerError(
          fused.aborted ? "cancelled" : "process_failed",
          "mlx_lm.fuse failed to merge the adapter.",
          fused.tail || undefined,
        ),
      };
    }
    let ggufPath: string | undefined;
    let modelId: string | undefined;
    if (options.gguf !== false) {
      if (!existsSync(this.paths.converterPath)) {
        return {
          ok: false,
          error: new TrainerError(
            "missing_converter",
            "The llama.cpp GGUF converter is not installed, so the fused model was saved but not converted.",
            "Run `kia train setup --yes` to install the GGUF tools, or run fuse with --no-gguf.",
          ),
        };
      }
      const precision = options.precision ?? "q4_k_m";
      const f16Path = join(run.fusedDir, "model-f16.gguf");
      const convertCommand = [
        this.python,
        this.paths.converterPath,
        run.fusedDir,
        "--outfile",
        f16Path,
        "--outtype",
        "f16",
      ];
      output(`$ ${convertCommand.join(" ")}`);
      const converted = await this.runStreaming(convertCommand, {
        cwd: this.paths.llamaDir,
        onOutput: output,
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (converted.code !== 0 || !existsSync(f16Path)) {
        return {
          ok: false,
          error: new TrainerError(
            "process_failed",
            "GGUF conversion failed.",
            converted.tail || undefined,
          ),
        };
      }
      if (precision === "f16") {
        ggufPath = f16Path;
      } else {
        if (!existsSync(this.quantizeBinary)) {
          return {
            ok: false,
            error: new TrainerError(
              "missing_converter",
              "llama-quantize is not installed.",
              "Run `kia engine install --yes` to install the engine runtime, or fuse with --precision f16.",
            ),
          };
        }
        const finalPath = join(run.fusedDir, `model-${precision}.gguf`);
        const quantizeCommand = [this.quantizeBinary, f16Path, finalPath, precision.toUpperCase()];
        output(`$ ${quantizeCommand.join(" ")}`);
        const quantized = await this.runStreaming(quantizeCommand, {
          cwd: this.paths.llamaDir,
          onOutput: output,
          ...(options.signal ? { signal: options.signal } : {}),
        });
        if (quantized.code !== 0 || !existsSync(finalPath)) {
          return {
            ok: false,
            error: new TrainerError(
              "process_failed",
              `Quantizing to ${precision} failed.`,
              quantized.tail || undefined,
            ),
          };
        }
        rmSync(f16Path, { force: true });
        ggufPath = finalPath;
      }
      if (options.install === true && ggufPath) {
        modelId = modelIdFor(run.baseModel, run.id);
        const modelsDir = enginePaths(this.paths.home).modelsDir;
        mkdirSync(modelsDir, { recursive: true });
        const target = join(modelsDir, `${modelId}.gguf`);
        copyFileSync(ggufPath, target);
        output(`Installed fine-tuned model: ${target}`);
      }
    }
    const updated: TrainingRun = {
      ...run,
      status: "fused",
      updatedAt: new Date().toISOString(),
      fusedDir: run.fusedDir,
      ...(ggufPath ? { ggufPath } : {}),
      ...(modelId ? { modelId } : {}),
    };
    delete updated.error;
    this.saveRun(updated);
    return {
      ok: true,
      run: updated,
      fusedDir: run.fusedDir,
      ...(ggufPath ? { ggufPath } : {}),
      ...(modelId ? { modelId } : {}),
    };
  }
}
