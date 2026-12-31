#!/usr/bin/env bun
import { accessSync, constants } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { AgentEvent, PermissionGate } from "@kia/agent-runtime";
import type { PermissionMode } from "@kia/permissions";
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
        return await runModels(provider);
      case "sessions":
        return runSessions(database);
      case "backup":
        return runBackup(database, settings);
      case "doctor":
        return await runDoctor(database, provider, options.workspace);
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

async function runModels(provider: ModelProvider): Promise<number> {
  const result = await provider.listModels();
  if (!result.ok) {
    line(`Error: ${result.error.message}`);
    line(result.error.recovery);
    return 1;
  }
  if (result.value.length === 0) {
    line("No models found. Install one with: ollama pull llama3.2:3b");
    return 0;
  }
  line("MODEL                       SIZE      TOOLS  VISION  CONTEXT");
  for (const model of result.value) {
    const size = model.sizeBytes ? `${(model.sizeBytes / 1e9).toFixed(1)}GB` : "-";
    line(
      `${model.id.padEnd(27)} ${size.padEnd(9)} ${(model.supportsTools ? "yes" : "no").padEnd(6)} ${(model.supportsVision ? "yes" : "no").padEnd(7)} ${model.contextWindow ?? "-"}`,
    );
  }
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

function makeGate(reader: ReturnType<typeof createInterface> | undefined): PermissionGate {
  return async (call, reason) => {
    if (!reader || !process.stdin.isTTY) {
      line(`[denied] ${call.name}: ${reason} (no interactive console to ask)`);
      return "deny";
    }
    line("");
    line(`Permission needed for tool "${call.name}": ${reason}`);
    line(`Arguments: ${JSON.stringify(call.arguments)}`);
    const answer = (await reader.question("Allow? [y/N] ")).trim().toLowerCase();
    return answer === "y" || answer === "yes" ? "allow" : "deny";
  };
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
      permissionGate: makeGate(reader),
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
          permissionGate: makeGate(reader),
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
      permissionGate: makeGate(reader),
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
