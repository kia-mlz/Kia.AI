import { resolve } from "node:path";
import type { PermissionRequest } from "@kia/permissions";
import { ok } from "@kia/shared";
import { runProcess } from "./process.ts";
import {
  errorOutcome,
  type KiaTool,
  okOutcome,
  optionalBoolean,
  optionalNumber,
  optionalString,
} from "./types.ts";

const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_OUTPUT = 12_000;

async function git(
  args: string[],
  workspace: string,
  signal: AbortSignal,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  const result = await runProcess(["git", ...args], {
    cwd: workspace,
    timeoutMs: GIT_TIMEOUT_MS,
    signal,
    maxOutputChars: GIT_MAX_OUTPUT,
  });
  if (result.cancelled) return { ok: false, message: "Git command was cancelled." };
  if (result.timedOut) return { ok: false, message: "Git command timed out." };
  const combined = [result.stdout.trimEnd(), result.stderr.trimEnd()]
    .filter((s) => s.length > 0)
    .join("\n");
  if (result.exitCode !== 0) {
    const lower = combined.toLowerCase();
    if (lower.includes("not a git repository")) {
      return { ok: false, message: "This workspace is not a git repository." };
    }
    return {
      ok: false,
      message:
        combined.length > 0 ? combined : `git exited with code ${result.exitCode ?? "unknown"}.`,
    };
  }
  return { ok: true, text: combined };
}

function readPermission(
  tool: string,
  workspace: string,
): Promise<ReturnType<typeof ok<PermissionRequest>>> {
  return Promise.resolve(ok({ tool, action: "read" as const, path: resolve(workspace) }));
}

export const gitStatusTool: KiaTool = {
  name: "git_status",
  description: "Show git branch and working tree status for the workspace.",
  action: "read",
  timeoutMs: GIT_TIMEOUT_MS + 1000,
  parameters: { type: "object", properties: {}, additionalProperties: false },
  permission: (_input, workspace) => readPermission("git_status", workspace),
  async execute(_input, context) {
    const result = await git(["status", "--short", "--branch"], context.workspace, context.signal);
    if (!result.ok) return errorOutcome(result.message);
    return okOutcome(result.text.length > 0 ? result.text : "(clean working tree)");
  },
};

export const gitDiffTool: KiaTool = {
  name: "git_diff",
  description:
    "Show unstaged changes, or staged changes when staged is true. Optionally limit to one path.",
  action: "read",
  timeoutMs: GIT_TIMEOUT_MS + 1000,
  parameters: {
    type: "object",
    properties: {
      staged: { type: "boolean", description: "Show staged changes (default false)." },
      path: { type: "string", description: "Optional path relative to the workspace root." },
    },
    additionalProperties: false,
  },
  permission: (_input, workspace) => readPermission("git_diff", workspace),
  async execute(input, context) {
    const stagedArg = optionalBoolean(input, "staged");
    if (!stagedArg.ok) return errorOutcome(stagedArg.error);
    const pathArg = optionalString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const args = ["diff", "--no-color"];
    if (stagedArg.value) args.push("--staged");
    if (pathArg.value !== undefined) args.push("--", pathArg.value);
    const result = await git(args, context.workspace, context.signal);
    if (!result.ok) return errorOutcome(result.message);
    return okOutcome(result.text.length > 0 ? result.text : "(no changes)");
  },
};

export const gitLogTool: KiaTool = {
  name: "git_log",
  description: "Show recent commits as one line each.",
  action: "read",
  timeoutMs: GIT_TIMEOUT_MS + 1000,
  parameters: {
    type: "object",
    properties: {
      limit: { type: "number", description: "Number of commits (default 10, max 100)." },
    },
    additionalProperties: false,
  },
  permission: (_input, workspace) => readPermission("git_log", workspace),
  async execute(input, context) {
    const limitArg = optionalNumber(input, "limit", { min: 1, max: 100 });
    if (!limitArg.ok) return errorOutcome(limitArg.error);
    const limit = limitArg.value ?? 10;
    const result = await git(
      ["log", "--oneline", "--no-color", "-n", String(limit)],
      context.workspace,
      context.signal,
    );
    if (!result.ok) return errorOutcome(result.message);
    return okOutcome(result.text.length > 0 ? result.text : "(no commits yet)");
  },
};
