import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PermissionEngine, PermissionRequest } from "@kia/permissions";
import { runProcess } from "@kia/tools";

export interface TestCommand {
  /** Short name: "test", "typecheck", "lint", "build", "check", "pytest", "cargo test". */
  name: string;
  /** Command line text that will run through the shell. */
  command: string;
  /** Why this command was detected. */
  reason: string;
}

export interface TestSummary {
  passed?: number;
  failed?: number;
  /** Plain summary lines found in the output. */
  lines: string[];
}

export interface TestRunResult {
  command: TestCommand;
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  summary: TestSummary;
  output: string;
}

export interface RunTestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputChars?: number;
}

const DEFAULT_TEST_TIMEOUT_MS = 120_000;
const MAX_TEST_OUTPUT_CHARS = 8_000;

/** Order in which detected commands are offered. Fast checks first. */
const SCRIPT_ORDER = ["test", "typecheck", "lint", "build", "check"];

/**
 * Find the test and check commands of a project from its files. Nothing is
 * executed and nothing is guessed beyond clear markers (package.json scripts,
 * bun lockfile, pytest config, Cargo.toml).
 */
export async function detectTestCommands(workspace: string): Promise<TestCommand[]> {
  const commands: TestCommand[] = [];
  const has = async (name: string): Promise<boolean> =>
    stat(join(workspace, name))
      .then(() => true)
      .catch(() => false);

  if (await has("package.json")) {
    try {
      const pkg = JSON.parse(await readFile(join(workspace, "package.json"), "utf8")) as {
        scripts?: Record<string, unknown>;
        packageManager?: unknown;
      };
      const scripts = pkg.scripts ?? {};
      for (const name of SCRIPT_ORDER) {
        const value = scripts[name];
        if (typeof value === "string" && value.trim().length > 0) {
          commands.push({
            name,
            // Run the script through the project's package manager, not the raw text.
            command: scriptCommand(name, pkg.packageManager),
            reason: `package.json script "${name}": ${value.trim()}`,
          });
        }
      }
      const hasTestScript = commands.some((c) => c.name === "test");
      if (!hasTestScript && ((await has("bun.lock")) || (await has("bun.lockb")))) {
        commands.push({
          name: "test",
          command: "bun test",
          reason: "bun project without a test script",
        });
      }
    } catch {
      // Broken package.json: no scripts are offered from it.
    }
  }

  if ((await has("Cargo.toml")) && !commands.some((c) => c.name === "cargo test")) {
    commands.push({ name: "cargo test", command: "cargo test", reason: "Cargo.toml found" });
  }

  if (await looksLikePytestProject(workspace, has)) {
    commands.push({
      name: "pytest",
      command: "pytest",
      reason: "pytest configuration or tests folder found",
    });
  }

  return commands;
}

function scriptCommand(name: string, packageManager: unknown): string {
  const manager = typeof packageManager === "string" ? packageManager.split("@")[0] : undefined;
  if (manager === "npm") return `npm run ${name}`;
  if (manager === "pnpm") return `pnpm run ${name}`;
  if (manager === "yarn") return `yarn run ${name}`;
  return `bun run ${name}`;
}

async function looksLikePytestProject(
  workspace: string,
  has: (name: string) => Promise<boolean>,
): Promise<boolean> {
  if ((await has("pytest.ini")) || (await has("conftest.py"))) return true;
  if (await has("tests")) return true;
  if (await has("pyproject.toml")) {
    try {
      const text = await readFile(join(workspace, "pyproject.toml"), "utf8");
      if (text.includes("[tool.pytest")) return true;
    } catch {
      // Ignore an unreadable file.
    }
  }
  return false;
}

/**
 * Decide whether a test command may run under the current permission mode.
 * Uses the same command policy as `run_command`.
 */
export function testPermissionRequest(command: TestCommand, workspace: string): PermissionRequest {
  return { tool: "run_tests", action: "execute", command: command.command, path: workspace };
}

/** Parse pass/fail counts from common test runner output. Best effort. */
export function summarizeTestOutput(output: string): TestSummary {
  const summary: TestSummary = { lines: [] };
  const lines = output.split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0) continue;
    // bun test: " 130 pass", " 1 fail", " 2 skip"
    let m = /^(\d+)\s+pass$/.exec(line);
    if (m) {
      summary.passed = (summary.passed ?? 0) + Number(m[1]);
      summary.lines.push(line);
      continue;
    }
    m = /^(\d+)\s+fail$/.exec(line);
    if (m) {
      summary.failed = (summary.failed ?? 0) + Number(m[1]);
      summary.lines.push(line);
      continue;
    }
    // vitest: "Tests  12 passed (12)"
    m = /^Tests\s+(\d+)\s+passed(?:\s*\((\d+)\))?/.exec(line);
    if (m) {
      summary.passed = Number(m[1]);
      summary.lines.push(line);
      continue;
    }
    // vitest with failures: "Tests  1 failed | 12 passed (13)"
    m = /^Tests\s+(\d+)\s+failed\s*\|\s*(\d+)\s+passed/.exec(line);
    if (m) {
      summary.failed = Number(m[1]);
      summary.passed = Number(m[2]);
      summary.lines.push(line);
      continue;
    }
    // jest: "Tests:       1 failed, 2 passed, 3 total"
    if (/^Tests:/.test(line)) {
      const failed = /(\d+)\s+failed/.exec(line);
      const passed = /(\d+)\s+passed/.exec(line);
      if (failed) summary.failed = Number(failed[1]);
      if (passed) summary.passed = Number(passed[1]);
      summary.lines.push(line);
      continue;
    }
    // pytest: "12 passed in 0.42s" / "1 failed, 11 passed"
    if (/^=*\s*\d+\s+(?:passed|failed)/.test(line) && /in\s+\d/.test(line)) {
      const failed = /(\d+)\s+failed/.exec(line);
      const passed = /(\d+)\s+passed/.exec(line);
      if (failed) summary.failed = Number(failed[1]);
      if (passed) summary.passed = Number(passed[1]);
      summary.lines.push(line);
    }
  }
  return summary;
}

/**
 * Run one detected test command in the workspace. Resolves from the sandbox:
 * the caller decides permission before calling this.
 */
export async function runTestCommand(
  workspace: string,
  command: TestCommand,
  options: RunTestOptions = {},
): Promise<TestRunResult> {
  const started = Date.now();
  const timeoutMs = Math.max(1000, Math.min(options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS, 600_000));
  // The process runner passes a minimal environment with PATH and HOME only.
  const result = await runProcess(["sh", "-c", command.command], {
    cwd: workspace,
    timeoutMs,
    signal: options.signal ?? new AbortController().signal,
    maxOutputChars: options.maxOutputChars ?? MAX_TEST_OUTPUT_CHARS,
  });
  const output = [result.stdout.trimEnd(), result.stderr.trimEnd()]
    .filter((s) => s.length > 0)
    .join("\n");
  const ok = result.exitCode === 0 && !result.timedOut && !result.cancelled;
  return {
    command,
    ok,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    durationMs: Date.now() - started,
    summary: summarizeTestOutput(output),
    output,
  };
}

export type TestRunOutcome =
  | { status: "ok"; results: TestRunResult[] }
  | { status: "failed"; results: TestRunResult[] }
  | { status: "needs_permission"; reason: string; command: TestCommand }
  | { status: "denied"; reason: string; command: TestCommand }
  | { status: "no_tests"; message: string }
  | { status: "error"; message: string };

export interface RequestTestRunOptions extends RunTestOptions {
  engine: PermissionEngine;
  /** True after the user approved this run. */
  approved: boolean;
  /** Run only the command with this name. Defaults to the first detected one. */
  name?: string;
}

/**
 * Detect, ask the permission engine, and run a project test command.
 * `needs_permission` means the caller must ask the user and call again with
 * `approved: true`.
 */
export async function requestTestRun(
  workspace: string,
  options: RequestTestRunOptions,
): Promise<TestRunOutcome> {
  const commands = await detectTestCommands(workspace);
  const selected = options.name ? commands.find((c) => c.name === options.name) : commands[0];
  if (!selected) {
    return {
      status: "no_tests",
      message: options.name
        ? `No test command named "${options.name}" was found in this project.`
        : "No test commands were found in this project.",
    };
  }
  const decision = options.engine.decide(testPermissionRequest(selected, workspace));
  if (decision.decision === "deny") {
    return { status: "denied", reason: decision.reason, command: selected };
  }
  if (decision.decision === "ask" && !options.approved) {
    return { status: "needs_permission", reason: decision.reason, command: selected };
  }
  const result = await runTestCommand(workspace, selected, options);
  return { status: result.ok ? "ok" : "failed", results: [result] };
}
