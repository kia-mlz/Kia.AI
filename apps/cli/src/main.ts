#!/usr/bin/env bun
import { accessSync, constants } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { AgentEvent, PermissionGate } from "@kia/agent-runtime";
import {
  CODING_TOOLS,
  detectTestCommands,
  GitWorkspace,
  previewFromToolCall,
  requestTestRun,
  suggestCommitMessage,
  truncateDiff,
} from "@kia/coding";
import {
  DEFAULT_ENGINE_MODEL,
  ENGINE_MODELS,
  EngineManager,
  type EngineProgress,
  findModelSpec,
  modelInfoFor,
  NativeProvider,
} from "@kia/engine";
import {
  discoverMcpTools,
  type HookDefinition,
  loadExtensions,
  runPreToolUseHooks,
  setPluginEnabled,
  skillsPrompt,
} from "@kia/extensions";
import {
  buildKnowledgeContext,
  DEFAULT_LEARN_EMBEDDING_MODEL,
  exportTrainingData,
  getLearnEmbeddingModel,
  getLearnIntervalMinutes,
  indexKnowledge,
  isLearnAutoEnabled,
  type KnowledgeHit,
  LearningScheduler,
  learningCycle,
  parseGithubTarget,
  searchKnowledge,
  setLearnAuto,
} from "@kia/learning";
import {
  FakeMediaBackend,
  type MediaBackend,
  MediaQueue,
  UnavailableMediaBackend,
} from "@kia/media";
import {
  getEmbeddingModel,
  getExtractionMode,
  indexMemories,
  isMemoryExtractionMode,
  looksLikeSecret,
  MEMORY_EXTRACTION_MODES,
  type MemoryCandidate,
  pendingCandidates,
  saveMemories,
  semanticSearch,
  setEmbeddingModel,
  setExtractionMode,
} from "@kia/memory";
import {
  fitModel,
  formatBytes,
  ModelManager,
  type PullProgress,
  type ResourceProfile,
} from "@kia/models";
import { PermissionEngine, type PermissionMode } from "@kia/permissions";
import {
  type EmbeddingProvider,
  type ModelProvider,
  OllamaProvider,
  type ProviderError,
} from "@kia/providers";
import { databasePath, kiaHome } from "@kia/shared";
import {
  backupDatabase,
  backupFilePath,
  KiaDatabase,
  type KnowledgeSourceKind,
  KnowledgeStore,
  MediaJobStore,
  MemoryEmbeddingStore,
  MemoryStore,
  RestoreError,
  restoreDatabase,
  SessionStore,
  SettingsStore,
  SqliteAuditLog,
} from "@kia/storage";
import type { KiaTool } from "@kia/tools";
import { resolveBaseModel, Trainer } from "@kia/training";
import { HELP_TEXT, parseArgs } from "./args.ts";
import { ChatRunner } from "./runner.ts";

const VERSION = "0.1.0";
const DEFAULT_MODEL = "llama3.2:3b";
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

function ollamaUrl(): string {
  return process.env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_URL;
}

/** Choose the model backend. The built-in native engine is the default. */
function createProvider(settings: SettingsStore, home: string): ModelProvider {
  const selected = process.env.KIA_PROVIDER?.trim() || settings.get("provider")?.trim() || "native";
  if (selected === "ollama") return new OllamaProvider({ baseUrl: ollamaUrl() });
  return new NativeProvider({ home });
}

function embedderOf(provider: ModelProvider): EmbeddingProvider | undefined {
  const candidate = provider as unknown as Partial<EmbeddingProvider>;
  return typeof candidate.embed === "function"
    ? (provider as unknown as EmbeddingProvider)
    : undefined;
}

function stdout(text: string): void {
  process.stdout.write(text);
}

function line(text = ""): void {
  stdout(`${text}\n`);
}

interface ResolvedOptions {
  model: string;
  mode: PermissionMode;
  workspace: string;
  session?: string;
}

function resolveOptions(
  parsed: { model?: string; mode?: PermissionMode; workspace?: string; session?: string },
  settings: SettingsStore,
  defaultModel: string = DEFAULT_MODEL,
): ResolvedOptions {
  const savedMode = settings.get("mode");
  const mode =
    parsed.mode ??
    (savedMode === "suggest" ||
    savedMode === "ask" ||
    savedMode === "auto-edit" ||
    savedMode === "full-auto"
      ? savedMode
      : undefined) ??
    "ask";
  return {
    model: parsed.model ?? settings.get("model") ?? process.env.KIA_MODEL ?? defaultModel,
    mode,
    workspace: resolve(parsed.workspace ?? process.cwd()),
    ...(parsed.session ? { session: parsed.session } : {}),
  };
}

async function main(argv: string[]): Promise<number> {
  const parsed = parse(parseArgs(argv));
  if (parsed === undefined) return 1;
  if (parsed.command === "help") {
    line(HELP_TEXT);
    return 0;
  }
  if (parsed.command === "version") {
    line(`Kia.AI ${VERSION}`);
    return 0;
  }

  if (parsed.command === "restore") {
    return runRestore(parsed.positionals[0]);
  }

  const database = KiaDatabase.open();
  database.migrate();
  const settings = new SettingsStore(database);
  const home = kiaHome();
  const provider = createProvider(settings, home);
  try {
    const options = resolveOptions(
      parsed,
      settings,
      provider.id === "native" ? DEFAULT_ENGINE_MODEL : DEFAULT_MODEL,
    );
    switch (parsed.command) {
      case "models":
        return await runModels(provider, settings, parsed.positionals, {
          ...(parsed.yes ? { yes: true } : {}),
          ...(parsed.profile ? { profile: parsed.profile } : {}),
          ...(parsed.keepAlive ? { keepAlive: parsed.keepAlive } : {}),
        });
      case "engine":
        return await runEngineCommand(settings, home, parsed);
      case "learn":
        return await runLearnCommand(database, options, parsed, provider);
      case "train":
        return await runTrainCommand(home, options.workspace, parsed);
      case "sessions":
        return runSessions(database);
      case "memory":
        return await runMemoryCommand(database, parsed, embedderOf(provider));
      case "skills":
        return await runSkillsCommand(database, options, parsed);
      case "plugins":
        return await runPluginsCommand(database, options, parsed);
      case "media":
        return await runMediaCommand(database, options, parsed);
      case "backup":
        return runBackup(database, settings);
      case "doctor":
        return await runDoctor(database, provider, options.workspace, home);
      case "tests":
        return await runTestsCommand(options, parsed);
      case "git":
        return await runGitCommand(options, parsed);
      case "chat":
        return await runChat(database, provider, options);
      case "ask": {
        const task = parsed.positionals.join(" ").trim();
        if (task.length === 0) {
          line("Usage: kia ask <text...> [--model name] [--mode mode] [--workspace path]");
          return 2;
        }
        return await runAsk(database, provider, options, task);
      }
      default:
        line(HELP_TEXT);
        return 0;
    }
  } finally {
    if (provider instanceof NativeProvider) await provider.close();
    database.close();
  }
}

function parse(parsed: ReturnType<typeof parseArgs>) {
  if (parsed.error) {
    line(`Error: ${parsed.error}`);
    line("");
    line(HELP_TEXT);
    return undefined;
  }
  return parsed;
}

async function runModels(
  provider: ModelProvider,
  settings: SettingsStore,
  positionals: string[],
  options: { yes?: boolean; profile?: ResourceProfile; keepAlive?: string },
): Promise<number> {
  if (provider instanceof NativeProvider) {
    return await runNativeModels(provider.manager, settings, positionals, options);
  }
  const sub = positionals[0] ?? "list";
  const manager = new ModelManager({
    provider,
    baseUrl: ollamaUrl(),
    profile: options.profile ?? savedProfile(settings),
  });
  if (sub === "list") return await listModels(manager, options.profile);
  if (sub === "loaded") return await listLoadedModels(manager);
  if (sub === "load" || sub === "unload") {
    const name = positionals[1];
    if (!name) {
      line(`Usage: kia models ${sub} <name>`);
      return 2;
    }
    return await changeLoadedModel(manager, sub, name, options.keepAlive);
  }
  if (sub === "pull" || sub === "remove") {
    const name = positionals[1];
    if (!name) {
      line(`Usage: kia models ${sub} <name>`);
      return 2;
    }
    return await changeModels(manager, sub, name, options.yes === true, options.profile, settings);
  }
  line(`Unknown models command: ${sub}. Use list, pull, remove, loaded, load, or unload.`);
  return 2;
}

async function listLoadedModels(manager: ModelManager): Promise<number> {
  const loaded = await manager.loaded();
  if (!loaded.ok) {
    line(`Error: ${loaded.error.message}`);
    line(loaded.error.recovery);
    return 1;
  }
  const hardware = await manager.hardwareInfo();
  if (loaded.models.length === 0) {
    line("No models are loaded in memory.");
    return 0;
  }
  line("MODEL                       MEMORY    VRAM      EXPIRES");
  let total = 0;
  let vram = 0;
  for (const model of loaded.models) {
    total += model.sizeBytes ?? 0;
    vram += model.sizeVramBytes ?? 0;
    const size = model.sizeBytes !== undefined ? formatBytes(model.sizeBytes) : "-";
    const vramText = model.sizeVramBytes !== undefined ? formatBytes(model.sizeVramBytes) : "-";
    const expires = model.expiresAt ? model.expiresAt.slice(0, 19).replace("T", " ") : "-";
    line(`${model.model.padEnd(27)} ${size.padEnd(9)} ${vramText.padEnd(9)} ${expires}`);
  }
  const percent =
    hardware.totalMemoryBytes > 0 ? Math.round((total / hardware.totalMemoryBytes) * 100) : 0;
  line("");
  line(
    `Loaded: ${loaded.models.length} model(s), ${formatBytes(total)} of ${formatBytes(hardware.totalMemoryBytes)} memory (${percent}%)` +
      (vram > 0 ? `, ${formatBytes(vram)} in GPU/unified memory` : ""),
  );
  return 0;
}

async function changeLoadedModel(
  manager: ModelManager,
  action: "load" | "unload",
  name: string,
  keepAlive: string | undefined,
): Promise<number> {
  if (action === "load") {
    const result = await manager.load(name, keepAlive ? { keepAlive } : {});
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    const size =
      result.loaded.sizeBytes !== undefined
        ? `, ${formatBytes(result.loaded.sizeBytes)} in memory`
        : "";
    line(`Loaded: ${result.model}${size}`);
    if (result.loaded.expiresAt) {
      line(`Stays loaded until: ${result.loaded.expiresAt.slice(0, 19).replace("T", " ")}`);
    }
    return 0;
  }
  const result = await manager.unload(name);
  if (!result.ok) {
    line(`Error: ${result.error.message}`);
    line(result.error.recovery);
    return 1;
  }
  line(`Unloaded: ${result.model}. The model files are still on disk.`);
  return 0;
}

function savedProfile(settings: SettingsStore): ResourceProfile {
  const value = settings.get("profile");
  return value === "low" || value === "balanced" || value === "high" ? value : "balanced";
}

async function listModels(manager: ModelManager, profile?: ResourceProfile): Promise<number> {
  const report = await manager.report(profile);
  if (!report.ok) {
    line(`Error: ${report.error.message}`);
    line(report.error.recovery);
    return 1;
  }
  const hw = report.hardware;
  const disk =
    hw.availableDiskBytes !== undefined ? `, disk free ${formatBytes(hw.availableDiskBytes)}` : "";
  line(
    `Machine: ${hw.cpuModel} (${hw.arch}), ${hw.cpuCount} cores, ${formatBytes(hw.totalMemoryBytes)} memory${disk}`,
  );
  line(`Profile: ${report.profile}`);
  if (report.models.length === 0) {
    line("No models installed. Install one with: kia models pull llama3.2:3b");
    return 0;
  }
  line("MODEL                       SIZE      TOOLS  VISION  CONTEXT  FIT    NOTE");
  for (const item of report.models) {
    const model = item.model;
    const size = model.sizeBytes ? `${formatBytes(model.sizeBytes)}` : "-";
    line(
      `${model.id.padEnd(27)} ${size.padEnd(9)} ${(model.supportsTools ? "yes" : "no").padEnd(6)} ${(model.supportsVision ? "yes" : "no").padEnd(7)} ${String(model.contextWindow ?? "-").padEnd(8)} ${item.fit.status.padEnd(6)} ${item.fit.reasons[0] ?? ""}`,
    );
  }
  return 0;
}

async function changeModels(
  manager: ModelManager,
  action: "pull" | "remove",
  name: string,
  yes: boolean,
  profile: ResourceProfile | undefined,
  settings: SettingsStore,
): Promise<number> {
  let confirmed = yes;
  if (!confirmed) {
    if (!process.stdin.isTTY) {
      line(
        `${action === "pull" ? "Download" : "Remove"} ${name}? Run with --yes to confirm without a prompt.`,
      );
      return 2;
    }
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const verb = action === "pull" ? "Download" : "Remove";
      const answer = (await reader.question(`${verb} model "${name}"? [y/N] `))
        .trim()
        .toLowerCase();
      confirmed = answer === "y" || answer === "yes";
    } finally {
      reader.close();
    }
  }
  if (!confirmed) {
    line("Cancelled. Nothing was changed.");
    return 1;
  }
  if (action === "remove") {
    const result = await manager.remove(name, { confirmed: true });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    line(`Removed: ${result.value.model}`);
    return 0;
  }
  if (profile) settings.set("profile", profile);
  let lastShown = 0;
  const onProgress = (progress: PullProgress): void => {
    const now = Date.now();
    if (progress.completedBytes === undefined || now - lastShown < 500) return;
    lastShown = now;
    const percent = progress.totalBytes
      ? ` ${Math.floor((progress.completedBytes / progress.totalBytes) * 100)}%`
      : "";
    line(
      `[${progress.status}] ${formatBytes(progress.completedBytes)} / ${formatBytes(progress.totalBytes ?? 0)}${percent}`,
    );
  };
  const result = await manager.pull(name, {
    confirmed: true,
    onProgress,
    ...(profile ? { profile } : {}),
  });
  if (!result.ok) {
    line(`Error: ${result.error.message}`);
    line(result.error.recovery);
    return 1;
  }
  line(`Installed: ${result.value.model}`);
  return 0;
}

async function confirmAction(prompt: string, yes: boolean | undefined): Promise<boolean> {
  if (yes === true) return true;
  if (!process.stdin.isTTY) return false;
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await reader.question(`${prompt} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    reader.close();
  }
}

function progressPrinter(): (progress: EngineProgress) => void {
  let lastShown = 0;
  return (progress) => {
    const now = Date.now();
    if (progress.completedBytes === undefined || now - lastShown < 500) return;
    lastShown = now;
    const percent = progress.totalBytes
      ? ` ${Math.floor((progress.completedBytes / progress.totalBytes) * 100)}%`
      : "";
    line(
      `[${progress.status}] ${formatBytes(progress.completedBytes)} / ${formatBytes(progress.totalBytes ?? 0)}${percent}`,
    );
  };
}

async function listEngineModels(
  manager: EngineManager,
  profile?: ResourceProfile,
): Promise<number> {
  const status = await manager.status();
  line(
    `Engine: ${status.runtimeInstalled ? status.runtimeVersion : "not installed (run: kia engine install --yes)"}`,
  );
  line(`Models folder: ${status.paths.modelsDir}`);
  if (status.models.length === 0) {
    line("No engine models installed.");
  } else {
    line("MODEL                       SIZE      TOOLS  CONTEXT  FIT    NOTE");
    for (const item of status.models) {
      const model = modelInfoFor(item.spec);
      const fit = fitModel(model, status.totalMemoryBytes ?? 0, profile ?? "balanced");
      line(
        `${model.id.padEnd(27)} ${formatBytes(item.sizeBytes).padEnd(9)} ${(model.supportsTools ? "yes" : "no").padEnd(6)} ${String(model.contextWindow ?? "-").padEnd(8)} ${fit.status.padEnd(6)} ${fit.reasons[0] ?? ""}`,
      );
    }
  }
  const installedIds = new Set(status.models.map((item) => item.spec.id));
  const available = ENGINE_MODELS.filter((spec) => !installedIds.has(spec.id));
  if (available.length > 0) {
    line("");
    line("Available to download (kia models pull <id>):");
    for (const spec of available) {
      line(
        `  ${spec.id.padEnd(27)} ${formatBytes(spec.sizeBytes).padEnd(9)} ${spec.parameterSize}${spec.supportsEmbedding ? " (embeddings)" : ""}`,
      );
    }
  }
  return 0;
}

async function runNativeModels(
  manager: EngineManager,
  settings: SettingsStore,
  positionals: string[],
  options: { yes?: boolean; profile?: ResourceProfile; keepAlive?: string },
): Promise<number> {
  const sub = positionals[0] ?? "list";
  if (sub === "list") return await listEngineModels(manager, options.profile);
  if (sub === "loaded") {
    line("The built-in engine loads a model on demand and stops it when Kia exits.");
    return 0;
  }
  if (sub === "load" || sub === "unload") {
    line("The built-in engine has no separate load step. A model loads on the first message.");
    return 0;
  }
  if (sub !== "pull" && sub !== "remove") {
    line("Usage: kia models [list|pull <model>|remove <model>] (built-in engine)");
    return 2;
  }
  const name = positionals[1];
  if (!name) {
    line(`Usage: kia models ${sub} <model>`);
    return 2;
  }
  if (!findModelSpec(name) && !manager.findInstalled(name)) {
    line(`Unknown engine model: ${name}. Run \`kia models\` to see available models.`);
    return 2;
  }
  const verb = sub === "pull" ? "Download" : "Remove";
  const confirmed = await confirmAction(`${verb} model "${name}"?`, options.yes);
  if (!confirmed) {
    line(`${verb} ${name}? Run with --yes to confirm without a prompt.`);
    return 2;
  }
  if (sub === "remove") {
    const result = await manager.removeModel(name, { confirmed: true });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    line(`Removed: ${result.model}`);
    return 0;
  }
  if (options.profile) settings.set("profile", options.profile);
  const result = await manager.pullModel(name, {
    confirmed: true,
    ...(options.profile ? { profile: options.profile } : {}),
    onProgress: progressPrinter(),
  });
  if (!result.ok) {
    line(`Error: ${result.error.message}`);
    line(result.error.recovery);
    return 1;
  }
  const spec = findModelSpec(name);
  const saved = settings.get("model");
  if (spec && !spec.supportsEmbedding && (!saved || !findModelSpec(saved))) {
    settings.set("model", spec.id);
  }
  line(`Installed: ${result.model}`);
  return 0;
}

async function runEngineCommand(
  settings: SettingsStore,
  home: string,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const manager = new EngineManager({ home });
  const sub = parsed.positionals[0] ?? "status";
  if (sub === "status") {
    const status = await manager.status();
    line(`Engine: ${status.runtimeInstalled ? status.runtimeVersion : "not installed"}`);
    line(`Runtime: ${status.paths.runtimeDir}`);
    line(`Binary: ${status.paths.binaryPath}${status.runtimeInstalled ? "" : " (missing)"}`);
    line(`Models folder: ${status.paths.modelsDir} (${status.models.length} installed)`);
    if (status.availableDiskBytes !== undefined) {
      line(`Disk free: ${formatBytes(status.availableDiskBytes)}`);
    }
    if (!status.runtimeInstalled) line("Install it with: kia engine install --yes");
    return status.runtimeInstalled ? 0 : 1;
  }
  if (sub === "install") {
    const confirmed = await confirmAction(
      "Download the built-in llama.cpp runtime from GitHub (about 18 MB)?",
      parsed.yes,
    );
    if (!confirmed) {
      line("Install the runtime? Run with --yes to confirm without a prompt.");
      return 2;
    }
    const result = await manager.installRuntime({
      confirmed: true,
      onProgress: progressPrinter(),
    });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    line(`Installed engine runtime: ${result.version}`);
    line(`Binary: ${result.binaryPath}`);
    return 0;
  }
  if (sub === "pull" || sub === "remove" || sub === "list") {
    return await runNativeModels(manager, settings, [sub, ...parsed.positionals.slice(1)], {
      ...(parsed.yes ? { yes: true } : {}),
      ...(parsed.profile ? { profile: parsed.profile } : {}),
    });
  }
  line("Usage: kia engine [status|install|list|pull <model>|remove <model>]");
  return 2;
}

async function runTrainCommand(
  home: string,
  workspace: string,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const trainer = new Trainer({ home });
  const sub = parsed.positionals[0] ?? "status";

  if (sub === "status") {
    const status = await trainer.status();
    line(
      `Platform: ${process.platform} ${process.arch}${status.platformSupported ? " (supported)" : " (MLX needs macOS on Apple Silicon)"}`,
    );
    line(`Trainer environment: ${trainer.paths.venvDir}${status.venv ? "" : " (missing)"}`);
    line(`uv: ${status.uv ?? "not found"}  python3: ${status.python3 ?? "not found"}`);
    line(`mlx-lm: ${status.mlxLmVersion ?? "not installed"}`);
    line(`GGUF tools: ${status.ggufTools ? "ready" : "not installed"}`);
    line(`Runs folder: ${status.trainingDir}`);
    if (!status.ready) {
      line("Install the optional trainer with: kia train setup --yes");
    }
    return status.ready ? 0 : 1;
  }

  if (sub === "setup") {
    const agreed = await confirmAction(
      "Install the MLX fine-tune tools into ~/.kia/trainer? This downloads mlx-lm and its Python packages (plus llama.cpp server source for GGUF conversion unless --no-gguf) from the internet.",
      parsed.yes,
    );
    if (!agreed) {
      line("Install the trainer? Run with --yes to confirm without a prompt.");
      return 2;
    }
    const result = await trainer.setup({
      confirmed: true,
      ...(parsed.noGguf ? { withGguf: false } : {}),
      onOutput: line,
    });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    for (const warning of result.warnings) line(`Warning: ${warning}`);
    line(`Trainer ready: mlx-lm ${result.status.mlxLmVersion ?? "unknown"}`);
    line(`GGUF tools: ${result.status.ggufTools ? "ready" : "not installed"}`);
    line(`Environment: ${trainer.paths.venvDir}`);
    return 0;
  }

  if (sub === "prepare") {
    const target = parsed.positionals[1];
    if (!target) {
      line("Usage: kia train prepare <file.jsonl> [--format chat|text] [--name <name>]");
      return 2;
    }
    const file = resolve(workspace, target);
    const result = trainer.prepare(file, {
      ...(parsed.datasetFormat ? { format: parsed.datasetFormat } : {}),
      ...(parsed.name ? { name: parsed.name } : {}),
    });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    const { run } = result;
    line(
      `Prepared run ${run.id} (${run.format}): ${run.rows.train} train, ${run.rows.valid} valid, ${run.rows.skipped} skipped.`,
    );
    line(`Data folder: ${run.dataDir}`);
    line(`Train it with: kia train start ${run.id} --yes`);
    return 0;
  }

  if (sub === "list") {
    const runs = trainer.list();
    if (runs.length === 0) {
      line("No fine-tune runs. Export data with: kia learn export data.jsonl");
      return 0;
    }
    for (const run of runs) {
      line(
        `${run.id}  [${run.status}]  ${run.rows.train}/${run.rows.valid} rows  base=${run.baseModel}  iters=${run.iters}  ${run.modelId ? `model=${run.modelId}` : ""}`,
      );
    }
    return 0;
  }

  if (sub === "start") {
    const target = parsed.positionals[1];
    if (!target) {
      line(
        "Usage: kia train start <export.jsonl|run-id> [--yes] [--base <hf-repo>] [--iters n] [--batch-size n] [--num-layers n] [--mask-prompt] [--resume]",
      );
      return 2;
    }
    const candidate = resolve(workspace, target);
    const looksLikeFile = target.toLowerCase().endsWith(".jsonl");
    if (looksLikeFile && !resolveSafe(candidate)) {
      line(`Error: file not found: ${candidate}`);
      return 1;
    }
    const isExportFile = looksLikeFile || resolveSafe(candidate);
    const label = isExportFile ? candidate : target;
    const agreed = await confirmAction(
      `Train a LoRA adapter on ${label}? MLX may download the base model (${resolveBaseModel(parsed.base)}) from Hugging Face on first use.`,
      parsed.yes,
    );
    if (!agreed) {
      line("Training needs confirmation because it can download the base model. Run with --yes.");
      return 2;
    }
    const result = await trainer.start({
      ...(isExportFile ? { exportFile: candidate } : { runId: target }),
      ...(parsed.datasetFormat ? { format: parsed.datasetFormat } : {}),
      ...(parsed.name ? { name: parsed.name } : {}),
      ...(parsed.base ? { base: parsed.base } : {}),
      ...(parsed.iters !== undefined ? { iters: parsed.iters } : {}),
      ...(parsed.batchSize !== undefined ? { batchSize: parsed.batchSize } : {}),
      ...(parsed.numLayers !== undefined ? { numLayers: parsed.numLayers } : {}),
      ...(parsed.maskPrompt !== undefined ? { maskPrompt: parsed.maskPrompt } : {}),
      ...(parsed.resume !== undefined ? { resume: parsed.resume } : {}),
      onOutput: line,
    });
    if (!result.ok) {
      line(`Error: ${result.error?.message ?? "Training failed."}`);
      line(result.error?.recovery ?? "");
      if (result.runId) line(`Run: ${result.runId}`);
      return 1;
    }
    line(`Trained adapter ${result.runId} (${result.run?.iters ?? 0} iterations).`);
    line(`Fuse and export with: kia train fuse ${result.runId} --install`);
    return 0;
  }

  if (sub === "fuse") {
    const runId = parsed.positionals[1];
    if (!runId) {
      line("Usage: kia train fuse <run-id> [--no-gguf] [--precision f16|q4_k_m|q8_0] [--install]");
      return 2;
    }
    const result = await trainer.fuse(runId, {
      ...(parsed.noGguf ? { gguf: false } : {}),
      ...(parsed.precision ? { precision: parsed.precision } : {}),
      ...(parsed.install !== undefined ? { install: parsed.install } : {}),
      onOutput: line,
    });
    if (!result.ok) {
      line(`Error: ${result.error.message}`);
      line(result.error.recovery);
      return 1;
    }
    line(`Fused model folder: ${result.fusedDir}`);
    if (result.ggufPath) line(`GGUF file: ${result.ggufPath}`);
    if (result.modelId) {
      line(`Installed model id: ${result.modelId}`);
      line(`Use it with: kia chat --model ${result.modelId}`);
    }
    return 0;
  }

  line(
    "Usage: kia train [status|setup [--yes]|prepare <file.jsonl>|start <file.jsonl|run-id>|list|fuse <run-id>]",
  );
  return 2;
}

function resolveSafe(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function printKnowledgeHit(hit: KnowledgeHit): void {
  const label = hit.source
    ? `${hit.source.kind}:${hit.source.target}${hit.chunk.path ? `#${hit.chunk.path}` : ""}`
    : "knowledge";
  const preview = hit.chunk.content.replace(/\s+/g, " ").slice(0, 240);
  line(`${hit.chunk.id}  [${label}]  ${preview}  (${hit.method} ${hit.score.toFixed(3)})`);
}

function knowledgeContext(
  database: KiaDatabase,
  provider: ModelProvider,
  settings: SettingsStore,
): (task: string) => Promise<string> {
  const embedder = embedderOf(provider);
  const model = getLearnEmbeddingModel(settings);
  return async (task: string) => {
    const ready =
      provider instanceof NativeProvider
        ? provider.manager.findInstalled(model) !== undefined
        : embedder !== undefined;
    return await buildKnowledgeContext(database, task, {
      ...(embedder && ready ? { embedder } : {}),
      model,
    });
  };
}

async function runLearnCommand(
  database: KiaDatabase,
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
  provider: ModelProvider,
): Promise<number> {
  const settings = new SettingsStore(database);
  const store = new KnowledgeStore(database);
  const embedder = embedderOf(provider);
  const embedModel = getLearnEmbeddingModel(settings);
  const embeddingReady = (): boolean =>
    embedder !== undefined &&
    (provider instanceof NativeProvider
      ? provider.manager.findInstalled(embedModel) !== undefined
      : true);
  const githubToken = process.env.GITHUB_TOKEN?.trim() || undefined;
  const sub = parsed.positionals[0] ?? "status";

  if (sub === "add") {
    const kind = parsed.positionals[1];
    const target = parsed.positionals.slice(2).join(" ").trim();
    if (
      (kind !== "project" && kind !== "github" && kind !== "web" && kind !== "note") ||
      target.length === 0
    ) {
      line("Usage: kia learn add <project|github|web|note> <target>");
      return 2;
    }
    if (kind === "github") {
      try {
        parseGithubTarget(target);
      } catch (cause) {
        line(`Error: ${cause instanceof Error ? cause.message : String(cause)}`);
        return 2;
      }
    }
    if (kind === "web" && !/^https?:\/\//i.test(target)) {
      line("Error: a web source must start with http:// or https://");
      return 2;
    }
    const added = store.addSource({ kind: kind as KnowledgeSourceKind, target });
    if (added.duplicate) {
      line(`Already saved: ${added.source.id} [${added.source.kind}] ${added.source.target}`);
    } else {
      line(`Added source ${added.source.id} [${added.source.kind}] ${added.source.target}`);
      line("Sync it with: kia learn sync");
    }
    return 0;
  }

  if (sub === "list" || sub === "sources") {
    const sources = store.listSources();
    if (sources.length === 0) {
      line("No learning sources. Add one with: kia learn add project <path>");
      return 0;
    }
    for (const source of sources) {
      const chunks = store.listChunks(source.id, 10000).length;
      const synced = source.lastSyncedAt
        ? source.lastSyncedAt.slice(0, 19).replace("T", " ")
        : "never";
      const error = source.lastError ? `  error: ${source.lastError}` : "";
      line(
        `${source.id}  [${source.kind}]  ${source.target}  chunks=${chunks}  last=${synced}${source.enabled ? "" : "  (disabled)"}${error}`,
      );
    }
    return 0;
  }

  if (sub === "remove") {
    const id = parsed.positionals[1];
    if (!id) {
      line("Usage: kia learn remove <id>");
      return 2;
    }
    if (!store.removeSource(id)) {
      line(`Source not found: ${id}`);
      return 1;
    }
    line(`Removed learning source ${id} and its chunks.`);
    return 0;
  }

  if (sub === "sync") {
    const id = parsed.positionals[1];
    if (id && !store.getSource(id)) {
      line(`Source not found: ${id}`);
      return 1;
    }
    const targets = id
      ? [store.getSource(id)].filter((item): item is NonNullable<typeof item> => item !== undefined)
      : store.listSources().filter((source) => source.enabled);
    if (targets.length === 0) {
      line("No learning sources. Add one with: kia learn add project <path>");
      return 0;
    }
    const network = targets.filter((source) => source.kind === "web" || source.kind === "github");
    if (network.length > 0) {
      const agreed = await confirmAction(
        `Fetch ${network.length} network source(s) from the internet?`,
        parsed.yes,
      );
      if (!agreed) {
        line("Fetching network sources needs confirmation. Run with --yes.");
        return 2;
      }
    }
    const embed = embeddingReady();
    if (!embed) {
      line("Note: no embedding model is ready; saving text only (keyword recall works).");
    }
    const summary = await learningCycle(database, {
      ...(id ? { sourceIds: [id] } : {}),
      ...(embed && embedder ? { embedder, embeddingModel: embedModel } : {}),
      ...(githubToken ? { githubToken } : {}),
      onSource: (result) => {
        if (result.ok) {
          line(
            `[ok] ${result.title}: +${result.added} new, ${result.kept} unchanged, -${result.removed} removed, ${result.embedded} embedded${result.error ? ` (${result.error})` : ""}`,
          );
        } else {
          line(`[failed] ${result.title}: ${result.error ?? "failed"}`);
        }
      },
    });
    line(
      `Synced ${summary.synced}/${summary.sources} source(s): ${summary.added} new chunk(s), ${summary.embedded} embedded.`,
    );
    return summary.failed > 0 ? 1 : 0;
  }

  if (sub === "search") {
    const query = parsed.positionals.slice(1).join(" ").trim();
    if (query.length === 0) {
      line("Usage: kia learn search <text> [--semantic]");
      return 2;
    }
    let hits: KnowledgeHit[];
    if (parsed.semantic) {
      if (!embeddingReady() || !embedder) {
        line(
          `Semantic search needs ${embedModel}. Install it with: kia models pull ${DEFAULT_LEARN_EMBEDDING_MODEL}`,
        );
        return 1;
      }
      hits = await searchKnowledge(database, query, {
        embedder,
        model: embedModel,
        limit: 8,
      });
    } else {
      hits = store.keywordSearch(query, { limit: 8 }).map((chunk) => ({
        chunk,
        source: store.sourceFor(chunk),
        score: 0.25,
        method: "keyword" as const,
      }));
    }
    if (hits.length === 0) {
      line("No matching knowledge.");
      return 0;
    }
    for (const hit of hits) printKnowledgeHit(hit);
    return 0;
  }

  if (sub === "index") {
    if (!embeddingReady() || !embedder) {
      line(
        `Embedding model ${embedModel} is not ready. Install it with: kia models pull ${DEFAULT_LEARN_EMBEDDING_MODEL}`,
      );
      return 1;
    }
    const result = await indexKnowledge(database, embedder, { model: embedModel });
    if (!result.ok) {
      line(`Error: ${result.error ?? "embedding failed"}`);
      return 1;
    }
    line(
      `Embedded ${result.embedded} knowledge chunk(s) with ${embedModel} (${result.skipped} already up to date).`,
    );
    return 0;
  }

  if (sub === "export") {
    const target = parsed.positionals[1];
    if (!target) {
      line("Usage: kia learn export <file.jsonl>");
      return 2;
    }
    const file = resolve(options.workspace, target);
    const result = await exportTrainingData(database, file);
    line(
      `Exported ${result.chunks} knowledge chunk(s) and ${result.conversations} conversation pair(s).`,
    );
    line(`File: ${result.path}`);
    line("This is a data file for optional fine-tuning; it does not change model weights.");
    return 0;
  }

  if (sub === "auto") {
    const action = parsed.positionals[1];
    if (action === "on" || action === "off") {
      setLearnAuto(settings, action === "on");
      line(
        `Automatic learning is ${action}. Interval: ${getLearnIntervalMinutes(settings)} minute(s).`,
      );
      if (action === "on") {
        line("Run `kia learn daemon` to keep the loop active in the background.");
      }
      return 0;
    }
    if (action === "status" || action === "") {
      line(`Automatic learning: ${isLearnAutoEnabled(settings) ? "on" : "off"}`);
      line(`Interval: ${getLearnIntervalMinutes(settings)} minute(s)`);
      return 0;
    }
    line("Usage: kia learn auto [on|off|status]");
    return 2;
  }

  if (sub === "daemon") {
    const seconds = parsed.interval ?? getLearnIntervalMinutes(settings) * 60;
    const scheduler = new LearningScheduler({
      intervalMs: seconds * 1000,
      run: async () => {
        const embed = embeddingReady();
        const summary = await learningCycle(database, {
          ...(embed && embedder ? { embedder, embeddingModel: embedModel } : {}),
          ...(githubToken ? { githubToken } : {}),
        });
        line(
          `[learn] ${new Date().toISOString().slice(0, 19).replace("T", " ")} synced ${summary.synced}/${summary.sources} source(s), +${summary.added} chunk(s), ${summary.embedded} embedded, ${summary.failed} failed`,
        );
      },
      onError: (cause) => {
        line(`[learn] error: ${cause instanceof Error ? cause.message : String(cause)}`);
      },
    });
    line(`Learning daemon started (every ${seconds}s). Press Ctrl+C to stop.`);
    await scheduler.tick();
    scheduler.start();
    await new Promise<void>((resolveStop) => {
      process.once("SIGINT", resolveStop);
      process.once("SIGTERM", resolveStop);
    });
    scheduler.stop();
    line("Learning daemon stopped.");
    return 0;
  }

  if (sub === "status") {
    const sources = store.listSources();
    line(`Automatic learning: ${isLearnAutoEnabled(settings) ? "on" : "off"}`);
    line(`Interval: ${getLearnIntervalMinutes(settings)} minute(s)`);
    line(`Embedding model: ${embedModel}${embeddingReady() ? " (ready)" : " (not installed)"}`);
    line(`Sources: ${sources.length}`);
    line(`Knowledge chunks: ${store.countChunks()} (${store.countEmbeddings()} embedded)`);
    const runs = store.listRuns(5);
    if (runs.length > 0) {
      line("Recent runs:");
      for (const run of runs) {
        const when = run.startedAt.slice(0, 19).replace("T", " ");
        line(
          `  ${when}  sources=${run.sources}  +${run.chunksAdded}  -${run.chunksRemoved}  embedded=${run.embedded}${run.error ? `  error=${run.error}` : ""}`,
        );
      }
    }
    return 0;
  }

  line(
    "Usage: kia learn [add <kind> <target>|list|remove <id>|sync [id] [--yes]|search <text> [--semantic]|index|export <file>|auto [on|off|status]|daemon [--interval s]|status]",
  );
  return 2;
}

function runSessions(database: KiaDatabase): number {
  const sessions = new SessionStore(database).list({ includeArchived: false, limit: 30 });
  if (sessions.length === 0) {
    line("No saved sessions.");
    return 0;
  }
  for (const session of sessions) {
    const title = session.title.length > 0 ? session.title : "(untitled)";
    line(`${session.id}  ${session.updatedAt.slice(0, 19).replace("T", " ")}  ${title}`);
  }
  line("");
  line("Continue a session with: kia chat --session <id>");
  return 0;
}

function printMemory(memory: { id: string; category: string; content: string }): void {
  line(`${memory.id}  [${memory.category}]  ${memory.content}`);
}

function printEmbedError(error: ProviderError, model: string): void {
  line(`Error: ${error.message}`);
  line(error.recovery);
  if (error.code === "model_not_found") {
    line(`Embedding model "${model}" is not installed. Install it with: kia models pull ${model}`);
  }
  line("Keyword search still works: kia memory search <text>");
}

async function runMemoryIndex(
  database: KiaDatabase,
  parsed: ReturnType<typeof parseArgs>,
  embedder: EmbeddingProvider | undefined,
): Promise<number> {
  const settings = new SettingsStore(database);
  const model = parsed.embedModel ?? getEmbeddingModel(settings);
  if (parsed.embedModel) setEmbeddingModel(settings, parsed.embedModel);
  if (!embedder) {
    line("Error: this model backend has no embedding support.");
    line("Use the built-in engine (default) with the embedding model installed.");
    return 1;
  }
  const result = await indexMemories(
    embedder,
    new MemoryEmbeddingStore(database),
    new MemoryStore(database),
    { model, ...(parsed.category ? { category: parsed.category } : {}) },
  );
  if (!result.ok) {
    printEmbedError(result.error, model);
    return 1;
  }
  line(
    `Embedded ${result.value.embedded} memories with ${model} (${result.value.skipped} already up to date).`,
  );
  return 0;
}

async function runSemanticMemorySearch(
  database: KiaDatabase,
  parsed: ReturnType<typeof parseArgs>,
  embedder: EmbeddingProvider | undefined,
  query: string,
): Promise<number> {
  const settings = new SettingsStore(database);
  const model = parsed.embedModel ?? getEmbeddingModel(settings);
  if (parsed.embedModel) setEmbeddingModel(settings, parsed.embedModel);
  if (!embedder) {
    line("Error: this model backend has no embedding support.");
    line("Use the built-in engine (default) with the embedding model installed.");
    return 1;
  }
  const store = new MemoryStore(database);
  const embeddings = new MemoryEmbeddingStore(database);
  const filter = parsed.category ? { category: parsed.category } : {};
  const indexed = await indexMemories(embedder, embeddings, store, { model, ...filter });
  if (!indexed.ok) {
    printEmbedError(indexed.error, model);
    return 1;
  }
  const hits = await semanticSearch(embedder, embeddings, store, query, {
    model,
    limit: 10,
    ...filter,
  });
  if (!hits.ok) {
    printEmbedError(hits.error, model);
    return 1;
  }
  if (hits.value.length === 0) {
    line("No matching memories.");
    return 0;
  }
  for (const hit of hits.value) {
    line(
      `${hit.memory.id}  [${hit.memory.category}]  ${hit.memory.content}  (score ${hit.score.toFixed(3)})`,
    );
  }
  return 0;
}

async function runMemoryCommand(
  database: KiaDatabase,
  parsed: ReturnType<typeof parseArgs>,
  embedder: EmbeddingProvider | undefined,
): Promise<number> {
  const store = new MemoryStore(database);
  const settings = new SettingsStore(database);
  const sub = parsed.positionals[0] ?? "list";
  const category = parsed.category;
  if (sub === "list") {
    const memories = store.list({ ...(category ? { category } : {}), limit: 50 });
    if (memories.length === 0) {
      line("No saved memories.");
      return 0;
    }
    for (const memory of memories) printMemory(memory);
    return 0;
  }
  if (sub === "index") {
    return await runMemoryIndex(database, parsed, embedder);
  }
  if (sub === "search") {
    const query = parsed.positionals.slice(1).join(" ").trim();
    if (query.length === 0) {
      line("Usage: kia memory search <text> [--semantic]");
      return 2;
    }
    if (parsed.semantic) {
      return await runSemanticMemorySearch(database, parsed, embedder, query);
    }
    const memories = store.search(query, { ...(category ? { category } : {}), limit: 20 });
    if (memories.length === 0) {
      line("No matching memories.");
      return 0;
    }
    for (const memory of memories) printMemory(memory);
    return 0;
  }
  if (sub === "add") {
    const content = parsed.positionals.slice(1).join(" ").trim();
    if (content.length === 0) {
      line("Usage: kia memory add <text> [--category user]");
      return 2;
    }
    if (looksLikeSecret(content)) {
      line("Refused: the text looks like it holds a password or token.");
      return 1;
    }
    const created = store.create({
      category: category ?? "user",
      content,
      source: "manual",
      confidence: 1,
      relevance: 0.8,
    });
    if (created.duplicate) {
      line(`Already saved: ${created.memory.id}`);
      return 0;
    }
    line(`Added memory ${created.memory.id} [${created.memory.category}]`);
    return 0;
  }
  if (sub === "delete") {
    const id = parsed.positionals[1];
    if (!id) {
      line("Usage: kia memory delete <id>");
      return 2;
    }
    if (!store.delete(id)) {
      line(`Memory not found: ${id}`);
      return 1;
    }
    line(`Deleted memory ${id}.`);
    return 0;
  }
  if (sub === "mode") {
    const requested = parsed.positionals[1];
    if (!requested) {
      line(`Memory extraction mode: ${getExtractionMode(settings)}`);
      line(
        `Modes: ${MEMORY_EXTRACTION_MODES.join(", ")} (off, ask before saving, or save automatically).`,
      );
      return 0;
    }
    if (!isMemoryExtractionMode(requested)) {
      line(`Unknown mode: ${requested}. Use off, ask, or auto.`);
      return 2;
    }
    setExtractionMode(settings, requested);
    line(`Memory extraction mode set to ${requested}.`);
    return 0;
  }
  if (sub === "extract") {
    const sessions = new SessionStore(database);
    const sessionId = parsed.session ?? sessions.list({ limit: 1 })[0]?.id;
    if (!sessionId) {
      line("No saved sessions.");
      return 0;
    }
    if (!sessions.get(sessionId)) {
      line(`Session not found: ${sessionId}`);
      return 1;
    }
    const candidates = pendingCandidates(store, sessions.listMessages(sessionId), { sessionId });
    if (candidates.length === 0) {
      line("No new memory candidates found.");
      return 0;
    }
    line(`Memory candidates from session ${sessionId}:`);
    for (const [index, candidate] of candidates.entries()) {
      line(`  ${index + 1}. [${candidate.category}] ${candidate.content}`);
    }
    let approved = parsed.yes === true;
    if (!approved) {
      if (!process.stdin.isTTY) {
        line(
          `Save ${candidates.length} memory candidate(s)? Run with --yes to confirm without a prompt.`,
        );
        return 2;
      }
      const reader = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (
          await reader.question(`Save ${candidates.length} memory candidate(s)? [y/N] `)
        )
          .trim()
          .toLowerCase();
        approved = answer === "y" || answer === "yes";
      } finally {
        reader.close();
      }
    }
    if (!approved) {
      line("Cancelled. Nothing was saved.");
      return 1;
    }
    const result = saveMemories(store, candidates);
    for (const memory of result.saved) {
      line(`Saved [${memory.category}] ${memory.content} (${memory.id})`);
    }
    for (const duplicate of result.duplicates) {
      line(`Already saved: ${duplicate.content}`);
    }
    for (const rejected of result.rejected) {
      line(`Skipped (looks like a secret): ${rejected.content}`);
    }
    return 0;
  }
  line(
    "Usage: kia memory [list|search <text> [--semantic]|index|add <text>|delete <id>|mode [off|ask|auto]|extract]",
  );
  return 2;
}

/**
 * Offer or save memories from one user message, according to the saved mode.
 * Without `confirm` (non-interactive use), only the `auto` mode saves.
 */
async function maybeSaveMemories(
  database: KiaDatabase,
  sessionId: string,
  userText: string,
  confirm?: (candidates: MemoryCandidate[]) => Promise<boolean>,
): Promise<void> {
  const mode = getExtractionMode(new SettingsStore(database));
  if (mode === "off") return;
  if (mode === "ask" && !confirm) return;
  const store = new MemoryStore(database);
  const candidates = pendingCandidates(store, [{ role: "user", content: userText }], {
    sessionId,
  });
  if (candidates.length === 0) return;
  if (mode === "ask") {
    line("");
    for (const candidate of candidates) {
      line(`Memory candidate [${candidate.category}]: ${candidate.content}`);
    }
    const approved = confirm ? await confirm(candidates) : false;
    if (!approved) {
      line("Memory not saved.");
      return;
    }
  }
  const result = saveMemories(store, candidates);
  for (const memory of result.saved) {
    line(`Memory saved [${memory.category}]: ${memory.content}`);
  }
  for (const rejected of result.rejected) {
    line(`Memory skipped (looks like a secret): ${rejected.content}`);
  }
}

function runBackup(database: KiaDatabase, settings: SettingsStore): number {
  const directory = settings.get("backupDir") ?? resolve(kiaHome(), "backups");
  const file = backupFilePath(directory);
  backupDatabase(database, file);
  line(`Backup written: ${file}`);
  line("Restore with: kia restore <file>");
  return 0;
}

function runRestore(file: string | undefined): number {
  if (!file) {
    line("Usage: kia restore <backup-file>");
    return 2;
  }
  const target = databasePath();
  try {
    const result = restoreDatabase(target, file);
    const database = KiaDatabase.open({ path: target });
    try {
      database.migrate();
      line(`Restored from: ${result.restoredFrom}`);
      line(`Database: ${result.databasePath} (schema version ${database.schemaVersion})`);
      if (result.previousDatabaseBackup) {
        line(`Previous database kept at: ${result.previousDatabaseBackup}`);
      }
    } finally {
      database.close();
    }
    return 0;
  } catch (cause) {
    if (cause instanceof RestoreError) {
      line(`Restore failed: ${cause.message}`);
      line("The current database was not changed.");
      return 1;
    }
    throw cause;
  }
}

async function runDoctor(
  database: KiaDatabase,
  provider: ModelProvider,
  workspace: string,
  home: string,
): Promise<number> {
  let healthy = true;
  const report = (ok: boolean, label: string, detail: string): void => {
    if (!ok) healthy = false;
    line(`[${ok ? "ok" : "fail"}] ${label}: ${detail}`);
  };
  report(
    database.integrityCheck() === "ok",
    "Database",
    `${database.path} (schema ${database.schemaVersion})`,
  );
  let workspaceOk = false;
  try {
    accessSync(workspace, constants.R_OK | constants.W_OK);
    workspaceOk = true;
  } catch {
    workspaceOk = false;
  }
  report(
    workspaceOk,
    "Workspace",
    `${workspace} (${workspaceOk ? "read and write" : "not accessible"})`,
  );
  if (provider instanceof NativeProvider) {
    const engine = new EngineManager({ home });
    const status = await engine.status();
    report(
      status.runtimeInstalled,
      "Model engine",
      status.runtimeInstalled
        ? `${status.runtimeVersion} at ${status.paths.binaryPath}`
        : "not installed (run: kia engine install --yes)",
    );
    report(
      status.models.length > 0,
      "Models",
      status.models.length > 0
        ? `${status.models.length} installed in ${status.paths.modelsDir}`
        : "none (run: kia models pull qwen2.5-3b-instruct)",
    );
    return healthy ? 0 : 1;
  }
  const health = await provider.health();
  if (health.ok) {
    const models = await provider.listModels();
    report(true, "Model server", `${provider.id} ${health.value.version ?? ""} at ${ollamaUrl()}`);
    report(
      models.ok && models.value.length > 0,
      "Models",
      models.ok ? `${models.value.length} installed` : models.error.message,
    );
  } else {
    report(false, "Model server", `${health.error.message} ${health.error.recovery}`);
  }
  return healthy ? 0 : 1;
}

function makeGate(
  reader: ReturnType<typeof createInterface> | undefined,
  workspace: string,
): PermissionGate {
  return async (call, reason) => {
    if (!reader || !process.stdin.isTTY) {
      line(`[denied] ${call.name}: ${reason} (no interactive console to ask)`);
      return "deny";
    }
    line("");
    line(`Permission needed for tool "${call.name}": ${reason}`);
    // Show the exact file change before the user approves it.
    const preview = await previewFromToolCall(workspace, call);
    if (preview) {
      if (preview.ok) {
        line(truncateDiff(preview.value.preview.diff, 120));
        line(
          `${preview.value.path}: +${preview.value.preview.additions} -${preview.value.preview.deletions}`,
        );
      } else {
        line(`Preview unavailable: ${preview.error.message}`);
      }
    } else {
      line(`Arguments: ${JSON.stringify(call.arguments)}`);
    }
    const answer = (await reader.question("Allow? [y/N] ")).trim().toLowerCase();
    return answer === "y" || answer === "yes" ? "allow" : "deny";
  };
}

async function runTestsCommand(
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const commands = await detectTestCommands(options.workspace);
  if (commands.length === 0) {
    line("No test commands were found in this project.");
    return 0;
  }
  const requested = parsed.positionals[0];
  if (!parsed.run) {
    line(`Workspace: ${options.workspace}`);
    for (const command of commands) {
      line(`  ${command.name.padEnd(10)} ${command.command.padEnd(24)} ${command.reason}`);
    }
    line("");
    line("Run one with: kia tests [name] --run [--yes] [--timeout ms]");
    return 0;
  }
  if (requested && !commands.some((c) => c.name === requested)) {
    line(
      `Unknown test command: ${requested}. Available: ${commands.map((c) => c.name).join(", ")}`,
    );
    return 2;
  }
  const engine = new PermissionEngine({ workspace: options.workspace, mode: options.mode });
  const base = {
    engine,
    ...(requested ? { name: requested } : {}),
    ...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
  };
  let outcome = await requestTestRun(options.workspace, { ...base, approved: false });
  if (outcome.status === "needs_permission") {
    let approved = parsed.yes === true;
    if (!approved && process.stdin.isTTY) {
      const reader = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (
          await reader.question(`Run \`${outcome.command.command}\`? ${outcome.reason} [y/N] `)
        )
          .trim()
          .toLowerCase();
        approved = answer === "y" || answer === "yes";
      } finally {
        reader.close();
      }
    }
    if (!approved) {
      line(`${outcome.reason} Run with --yes to confirm without a prompt.`);
      return 2;
    }
    outcome = await requestTestRun(options.workspace, { ...base, approved: true });
  }
  if (outcome.status === "needs_permission") {
    line(outcome.reason);
    return 1;
  }
  if (outcome.status === "denied") {
    line(`Denied: ${outcome.reason}`);
    return 1;
  }
  if (outcome.status === "no_tests" || outcome.status === "error") {
    line(outcome.message);
    return 1;
  }
  const result = outcome.results[0];
  if (!result) return 1;
  const counts: string[] = [];
  if (result.summary.passed !== undefined) counts.push(`${result.summary.passed} passed`);
  if (result.summary.failed !== undefined) counts.push(`${result.summary.failed} failed`);
  line(
    `[${result.ok ? "passed" : result.timedOut ? "timed out" : "failed"}] ${result.command.command} (${result.durationMs} ms)`,
  );
  if (counts.length > 0) line(`Summary: ${counts.join(", ")}`);
  if (result.output.length > 0) {
    const cut =
      result.output.length > 4000
        ? `${result.output.slice(-4000)}\n[earlier output cut]`
        : result.output;
    line(cut);
  }
  return outcome.status === "ok" ? 0 : 1;
}

async function runGitCommand(
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const gw = new GitWorkspace(options.workspace);
  const sub = parsed.positionals[0] ?? "status";
  if (sub === "status" || sub === "suggest") {
    const status = await gw.status();
    if (!status.ok) {
      line(`Error: ${status.error}`);
      return 1;
    }
    if (sub === "suggest") {
      if (status.value.clean) {
        line("Nothing to commit.");
        return 0;
      }
      line(suggestCommitMessage(status.value.entries));
      return 0;
    }
    line(`Branch: ${status.value.branch}`);
    if (status.value.clean) {
      line("Working tree is clean.");
      return 0;
    }
    for (const entry of status.value.entries) {
      line(`${entry.index}${entry.worktree} ${entry.path}`);
    }
    line("");
    line(`Suggested message: ${suggestCommitMessage(status.value.entries)}`);
    return 0;
  }
  if (sub === "branch") {
    const name = parsed.positionals[1];
    if (!name) {
      const branches = await gw.branches();
      if (!branches.ok) {
        line(`Error: ${branches.error}`);
        return 1;
      }
      const current = await gw.currentBranch();
      for (const branch of branches.value) {
        line(`${branch === (current.ok ? current.value : "") ? "*" : " "} ${branch}`);
      }
      return 0;
    }
    const created = await gw.createBranch(name);
    if (!created.ok) {
      line(`Error: ${created.error}`);
      return 1;
    }
    line(`Created and switched to branch: ${created.value}`);
    return 0;
  }
  if (sub === "switch") {
    const name = parsed.positionals[1];
    if (!name) {
      line("Usage: kia git switch <branch>");
      return 2;
    }
    const switched = await gw.switchBranch(name);
    if (!switched.ok) {
      line(`Error: ${switched.error}`);
      return 1;
    }
    line(`Switched to branch: ${switched.value}`);
    return 0;
  }
  if (sub === "commit") {
    const message = parsed.message ?? parsed.positionals.slice(1).join(" ").trim();
    if (!message) {
      const status = await gw.status();
      if (status.ok && !status.value.clean) {
        line(`Suggested message: ${suggestCommitMessage(status.value.entries)}`);
      }
      line('Use: kia git commit -m "your message"');
      return 2;
    }
    const result = await gw.commit(message);
    if (!result.ok) {
      line(`Error: ${result.error}`);
      return 1;
    }
    line(`Committed ${result.value.hash}: ${result.value.message}`);
    line(`Files: ${result.value.files.join(", ")}`);
    line("Nothing was pushed. Push yourself when ready.");
    return 0;
  }
  line("Usage: kia git [status|suggest|branch [name]|switch <name>|commit -m <message>]");
  return 2;
}

interface ExtensionContext {
  systemPrompt?: string;
  extraTools: KiaTool[];
  hooks: HookDefinition[];
}

/** Load enabled plugins: skills go to the system prompt, MCP tools into the registry. */
async function extensionContext(
  database: KiaDatabase,
  workspace: string,
): Promise<ExtensionContext> {
  const settings = new SettingsStore(database);
  const loaded = await loadExtensions({ home: kiaHome(), workspace, settings });
  for (const error of loaded.errors) line(`[extensions] ${error}`);
  const mcpTools: KiaTool[] = [];
  if (Object.keys(loaded.mcpServers).length > 0) {
    const found = await discoverMcpTools(loaded.mcpServers, { cwd: workspace });
    for (const error of found.errors) line(`[extensions] ${error}`);
    mcpTools.push(...found.tools);
  }
  if (mcpTools.length > 0) {
    line(`[extensions] ${mcpTools.length} MCP tool(s) available (each call needs approval).`);
  }
  const prompt = skillsPrompt(loaded.skills);
  return {
    ...(prompt.length > 0 ? { systemPrompt: prompt } : {}),
    extraTools: [...CODING_TOOLS, ...mcpTools],
    hooks: loaded.hooks,
  };
}

/** Run pre_tool_use hooks before the normal approval prompt. */
function gateWithHooks(
  gate: PermissionGate,
  hooks: readonly HookDefinition[],
  workspace: string,
): PermissionGate {
  if (hooks.length === 0) return gate;
  return async (call, reason, signal) => {
    const decision = await runPreToolUseHooks(hooks, {
      tool: call.name,
      args: call.arguments,
      workspace,
      signal,
    });
    if (!decision.allowed) {
      line(`[hook denied] ${call.name}: ${decision.reason}`);
      return "deny";
    }
    return gate(call, reason, signal);
  };
}

async function runSkillsCommand(
  database: KiaDatabase,
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const settings = new SettingsStore(database);
  const loaded = await loadExtensions({ home: kiaHome(), workspace: options.workspace, settings });
  for (const error of loaded.errors) line(`[extensions] ${error}`);
  const sub = parsed.positionals[0] ?? "list";
  if (sub === "list") {
    if (loaded.skills.length === 0) {
      line("No skills found. Add a Markdown skill in ~/.kia/skills or enable a plugin.");
      return 0;
    }
    for (const skill of loaded.skills) {
      line(`${skill.name}  ${skill.description}  (${skill.path})`);
    }
    return 0;
  }
  if (sub === "show") {
    const name = parsed.positionals[1];
    if (!name) {
      line("Usage: kia skills show <name>");
      return 2;
    }
    const skill = loaded.skills.find((item) => item.name === name);
    if (!skill) {
      line(`Skill not found: ${name}`);
      return 1;
    }
    line(`# ${skill.name}`);
    line(skill.description);
    line("");
    line(skill.body);
    return 0;
  }
  line("Usage: kia skills [list|show <name>]");
  return 2;
}

async function runPluginsCommand(
  database: KiaDatabase,
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const settings = new SettingsStore(database);
  const loaded = await loadExtensions({ home: kiaHome(), workspace: options.workspace, settings });
  for (const error of loaded.errors) line(`[extensions] ${error}`);
  const sub = parsed.positionals[0] ?? "list";
  if (sub === "list") {
    if (loaded.plugins.length === 0) {
      line(
        "No plugins found. Add a plugin folder with plugin.json in ~/.kia/plugins or <workspace>/.kia/plugins.",
      );
      return 0;
    }
    for (const plugin of loaded.plugins) {
      const enabled = loaded.enabledNames.includes(plugin.name);
      const counts = `${plugin.skills.length} skill(s), ${Object.keys(plugin.mcpServers).length} MCP server(s), ${plugin.hooks.length} hook(s)`;
      const version = plugin.version.length > 0 ? ` ${plugin.version}` : "";
      line(
        `${enabled ? "enabled " : "disabled"}  ${plugin.name}${version}  (${counts})  ${plugin.dir}`,
      );
    }
    line("");
    line("Enable a plugin with: kia plugins enable <name>");
    return 0;
  }
  if (sub === "enable" || sub === "disable") {
    const name = parsed.positionals[1];
    if (!name) {
      line(`Usage: kia plugins ${sub} <name>`);
      return 2;
    }
    if (!loaded.plugins.some((plugin) => plugin.name === name)) {
      line(`Plugin not found: ${name}`);
      return 1;
    }
    setPluginEnabled(settings, name, sub === "enable");
    line(
      sub === "enable"
        ? `Enabled plugin: ${name}. Its skills, MCP servers, and hooks load on the next chat or ask.`
        : `Disabled plugin: ${name}.`,
    );
    return 0;
  }
  line("Usage: kia plugins [list|enable <name>|disable <name>]");
  return 2;
}

function mediaBackend(name: string): MediaBackend | undefined {
  if (name === "fake") return new FakeMediaBackend();
  if (name === "none") return new UnavailableMediaBackend();
  return undefined;
}

function printMediaJob(job: {
  id: string;
  status: string;
  kind: string;
  prompt: string;
  inputPath?: string;
  backend?: string;
  resultPath?: string;
  resultText?: string;
  errorCode?: string;
  errorMessage?: string;
}): void {
  const detail =
    job.status === "done"
      ? (job.resultPath ?? job.resultText ?? "")
      : job.status === "failed"
        ? `${job.errorCode ?? "error"}: ${job.errorMessage ?? ""}`
        : job.prompt || job.inputPath || "";
  line(
    `${job.id}  ${job.status.padEnd(9)} ${job.kind.padEnd(16)} ${(job.backend ?? "-").padEnd(5)} ${detail}`,
  );
}

async function runMediaCommand(
  database: KiaDatabase,
  options: ResolvedOptions,
  parsed: ReturnType<typeof parseArgs>,
): Promise<number> {
  const settings = new SettingsStore(database);
  const store = new MediaJobStore(database);
  const queue = new MediaQueue({ store, audit: new SqliteAuditLog(database) });
  const sub = parsed.positionals[0] ?? "list";
  if (sub === "list") {
    const jobs = store.list({ limit: 30 });
    if (jobs.length === 0) {
      line("No media jobs.");
      return 0;
    }
    for (const job of jobs) printMediaJob(job);
    return 0;
  }
  if (sub === "cancel") {
    const id = parsed.positionals[1];
    if (!id) {
      line("Usage: kia media cancel <id>");
      return 2;
    }
    if (!queue.cancel(id)) {
      line(`No queued media job with id: ${id}`);
      return 1;
    }
    line(`Cancelled media job ${id}.`);
    return 0;
  }
  const backendName = parsed.backend ?? settings.get("media.backend") ?? "none";
  const backend = mediaBackend(backendName);
  if (!backend) {
    line(`Unknown media backend: ${backendName}. Available: none, fake.`);
    return 2;
  }
  if (sub === "run") {
    queue.requeueRunning();
    const summary = await queue.runAll(backend);
    if (summary.processed === 0) {
      line("No queued media jobs.");
      return 0;
    }
    for (const job of summary.jobs) {
      if (job.status === "done") {
        line(`[done] ${job.kind} ${job.id}: ${job.resultPath ?? job.resultText ?? ""}`);
      } else {
        line(`[failed] ${job.kind} ${job.id}: ${job.errorCode}: ${job.errorMessage}`);
      }
      if (job.status === "failed") {
        line(
          "Hint: run with --backend fake for a test backend, or configure a real media backend.",
        );
      }
    }
    line(`Processed ${summary.processed} job(s): ${summary.done} done, ${summary.failed} failed.`);
    return summary.failed > 0 ? 1 : 0;
  }
  const rest = parsed.positionals.slice(1);
  const inputPath = (value: string | undefined): string | undefined =>
    value ? resolve(options.workspace, value) : undefined;
  let input: Parameters<MediaQueue["enqueue"]>[0] | undefined;
  if (sub === "image" || sub === "video") {
    const prompt = rest.join(" ").trim();
    if (prompt.length === 0) {
      line(`Usage: kia media ${sub} <prompt> [--run] [--backend none|fake]`);
      return 2;
    }
    input = { kind: sub === "image" ? "image_generate" : "video_generate", prompt };
  } else if (sub === "edit") {
    const file = inputPath(rest[0]);
    const instruction = rest.slice(1).join(" ").trim();
    if (!file || instruction.length === 0) {
      line("Usage: kia media edit <file> <instruction> [--run] [--backend none|fake]");
      return 2;
    }
    input = { kind: "image_edit", prompt: instruction, inputPath: file };
  } else if (sub === "understand") {
    const file = inputPath(rest[0]);
    if (!file) {
      line("Usage: kia media understand <file> [question] [--run] [--backend none|fake]");
      return 2;
    }
    input = { kind: "image_understand", prompt: rest.slice(1).join(" ").trim(), inputPath: file };
  } else if (sub === "audio") {
    const file = inputPath(rest[0]);
    if (!file) {
      line("Usage: kia media audio <file> [--run] [--backend none|fake]");
      return 2;
    }
    input = { kind: "audio_transcribe", inputPath: file };
  } else {
    line(
      "Usage: kia media [list|image <prompt>|edit <file> <text>|understand <file> [question]|audio <file>|video <prompt>|run|cancel <id>]",
    );
    return 2;
  }
  const job = queue.enqueue(input);
  line(`Queued ${job.kind} job ${job.id}.`);
  if (!parsed.run) {
    line("Run queued jobs with: kia media run");
    return 0;
  }
  const ran = await queue.runNext(backend);
  if (!ran) {
    line("No queued media jobs.");
    return 0;
  }
  if (ran.status === "done") {
    line(`[done] ${ran.kind}: ${ran.resultPath ?? ran.resultText ?? ""}`);
    return 0;
  }
  line(`[failed] ${ran.kind}: ${ran.errorCode}: ${ran.errorMessage}`);
  line("Hint: run with --backend fake for a test backend, or configure a real media backend.");
  return 1;
}

async function runChat(
  database: KiaDatabase,
  provider: ModelProvider,
  options: ResolvedOptions,
): Promise<number> {
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });
  try {
    const settings = new SettingsStore(database);
    const ext = await extensionContext(database, options.workspace);
    let runner = new ChatRunner({
      provider,
      database,
      workspace: options.workspace,
      mode: options.mode,
      model: options.model,
      ...(options.session ? { sessionId: options.session } : {}),
      ...(ext.systemPrompt ? { systemPrompt: ext.systemPrompt } : {}),
      contextProvider: knowledgeContext(database, provider, settings),
      permissionGate: gateWithHooks(
        makeGate(reader, options.workspace),
        ext.hooks,
        options.workspace,
      ),
      extraTools: ext.extraTools,
    });
    line(`Kia.AI ${VERSION} · model: ${runner.currentModel} · mode: ${runner.currentMode}`);
    line(`Workspace: ${options.workspace}`);
    line(`Session: ${runner.sessionId}`);
    line("Type /help for commands, /exit to quit.");
    while (true) {
      let input: string;
      try {
        input = await reader.question("\n> ");
      } catch {
        break; // Input closed (Ctrl+D).
      }
      const text = input.trim();
      if (text.length === 0) continue;
      if (text === "/exit" || text === "/quit") break;
      if (text === "/help") {
        line("/exit  leave   /new  new session   /mode <mode>   /model <name>");
        continue;
      }
      if (text === "/new") {
        runner = new ChatRunner({
          provider,
          database,
          workspace: options.workspace,
          mode: runner.currentMode,
          model: runner.currentModel,
          ...(ext.systemPrompt ? { systemPrompt: ext.systemPrompt } : {}),
          contextProvider: knowledgeContext(database, provider, settings),
          permissionGate: gateWithHooks(
            makeGate(reader, options.workspace),
            ext.hooks,
            options.workspace,
          ),
          extraTools: ext.extraTools,
        });
        line(`New session: ${runner.sessionId}`);
        continue;
      }
      if (text.startsWith("/mode ")) {
        const mode = text.slice(6).trim();
        if (mode === "suggest" || mode === "ask" || mode === "auto-edit" || mode === "full-auto") {
          runner.setMode(mode);
          settings.set("mode", mode);
          line(`Mode set to ${mode}.`);
        } else {
          line("Mode must be: suggest, ask, auto-edit, or full-auto.");
        }
        continue;
      }
      if (text.startsWith("/model ")) {
        const model = text.slice(7).trim();
        if (model.length > 0) {
          runner.setModel(model);
          settings.set("model", model);
          line(`Model set to ${model}.`);
        }
        continue;
      }
      if (text.startsWith("/")) {
        line("Unknown chat command. Type /help.");
        continue;
      }
      const ok = await printAnswer(runner, text);
      if (ok && process.stdin.isTTY) {
        await maybeSaveMemories(database, runner.sessionId, text, async () => {
          const answer = (await reader.question("Save this memory? [y/N] ")).trim().toLowerCase();
          return answer === "y" || answer === "yes";
        });
      }
    }
    return 0;
  } finally {
    reader.close();
  }
}

async function runAsk(
  database: KiaDatabase,
  provider: ModelProvider,
  options: ResolvedOptions,
  task: string,
): Promise<number> {
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: process.stdin.isTTY,
  });
  try {
    const settings = new SettingsStore(database);
    const ext = await extensionContext(database, options.workspace);
    const runner = new ChatRunner({
      provider,
      database,
      workspace: options.workspace,
      mode: options.mode,
      model: options.model,
      ...(options.session ? { sessionId: options.session } : {}),
      ...(ext.systemPrompt ? { systemPrompt: ext.systemPrompt } : {}),
      contextProvider: knowledgeContext(database, provider, settings),
      permissionGate: gateWithHooks(
        makeGate(reader, options.workspace),
        ext.hooks,
        options.workspace,
      ),
      extraTools: ext.extraTools,
    });
    const result = await printAnswer(runner, task);
    if (result) await maybeSaveMemories(database, runner.sessionId, task);
    return result ? 0 : 1;
  } finally {
    reader.close();
  }
}

async function printAnswer(runner: ChatRunner, task: string): Promise<boolean> {
  let wroteText = false;
  const result = await runner.send(task, (event: AgentEvent) => {
    if (event.type === "text") {
      stdout(event.delta);
      wroteText = true;
    } else if (event.type === "tool_start") {
      if (wroteText) {
        line();
        wroteText = false;
      }
      line(`[tool] ${event.call.name} ${JSON.stringify(event.call.arguments)}`);
    } else if (event.type === "tool_result") {
      const preview = event.output.length > 300 ? `${event.output.slice(0, 300)}...` : event.output;
      line(`[tool ${event.status}] ${preview.replace(/\s*\n\s*/g, " ⏎ ")}`);
    }
  });
  if (wroteText) line();
  if (!result.ok) {
    line(`Error: ${result.error ?? "The run failed."}`);
    return false;
  }
  return true;
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((cause: unknown) => {
      console.error(cause instanceof Error ? cause.message : String(cause));
      process.exitCode = 1;
    });
}
