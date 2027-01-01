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
import { formatBytes, ModelManager, type PullProgress, type ResourceProfile } from "@kia/models";
import { PermissionEngine, type PermissionMode } from "@kia/permissions";
import { type ModelProvider, OllamaProvider } from "@kia/providers";
import { databasePath, kiaHome } from "@kia/shared";
import {
  backupDatabase,
  backupFilePath,
  KiaDatabase,
  RestoreError,
  restoreDatabase,
  SessionStore,
  SettingsStore,
} from "@kia/storage";
import { HELP_TEXT, parseArgs } from "./args.ts";
import { ChatRunner } from "./runner.ts";

const VERSION = "0.1.0";
const DEFAULT_MODEL = "llama3.2:3b";
const DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434";

function ollamaUrl(): string {
  return process.env.OLLAMA_HOST?.trim() || DEFAULT_OLLAMA_URL;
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
    model: parsed.model ?? settings.get("model") ?? process.env.KIA_MODEL ?? DEFAULT_MODEL,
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
  try {
    const settings = new SettingsStore(database);
    const options = resolveOptions(parsed, settings);
    const provider = new OllamaProvider({ baseUrl: ollamaUrl() });
    switch (parsed.command) {
      case "models":
        return await runModels(provider, settings, parsed.positionals, {
          ...(parsed.yes ? { yes: true } : {}),
          ...(parsed.profile ? { profile: parsed.profile } : {}),
        });
      case "sessions":
        return runSessions(database);
      case "backup":
        return runBackup(database, settings);
      case "doctor":
        return await runDoctor(database, provider, options.workspace);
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
  options: { yes?: boolean; profile?: ResourceProfile },
): Promise<number> {
  const sub = positionals[0] ?? "list";
  const manager = new ModelManager({
    provider,
    baseUrl: ollamaUrl(),
    profile: options.profile ?? savedProfile(settings),
  });
  if (sub === "list") return await listModels(manager, options.profile);
  if (sub === "pull" || sub === "remove") {
    const name = positionals[1];
    if (!name) {
      line(`Usage: kia models ${sub} <name>`);
      return 2;
    }
    return await changeModels(manager, sub, name, options.yes === true, options.profile, settings);
  }
  line(`Unknown models command: ${sub}. Use list, pull, or remove.`);
  return 2;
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
    let runner = new ChatRunner({
      provider,
      database,
      workspace: options.workspace,
      mode: options.mode,
      model: options.model,
      ...(options.session ? { sessionId: options.session } : {}),
      permissionGate: makeGate(reader, options.workspace),
      extraTools: CODING_TOOLS,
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
          permissionGate: makeGate(reader, options.workspace),
          extraTools: CODING_TOOLS,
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
      await printAnswer(runner, text);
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
    const runner = new ChatRunner({
      provider,
      database,
      workspace: options.workspace,
      mode: options.mode,
      model: options.model,
      ...(options.session ? { sessionId: options.session } : {}),
      permissionGate: makeGate(reader, options.workspace),
      extraTools: CODING_TOOLS,
    });
    const result = await printAnswer(runner, task);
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
