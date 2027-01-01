import { runProcess } from "@kia/tools";
import type { HookDefinition } from "./plugins.ts";

export interface HookContext {
  tool: string;
  args: Record<string, unknown>;
  workspace: string;
  signal?: AbortSignal;
}

export interface HookDecision {
  allowed: boolean;
  /** Why the hook denied the call. Empty when allowed. */
  deniedBy: string;
  reason: string;
}

const MAX_HOOK_OUTPUT = 4000;

/**
 * Run `pre_tool_use` hooks in order before a tool call runs. A hook is a
 * command with a fixed argument list (never a shell):
 *
 * - exit code 0: allow, continue with the next hook.
 * - exit code 2: deny; the first line of stderr (or stdout) is the reason.
 * - any other exit code, timeout, or spawn failure: deny (safe by default).
 *
 * Tool details go to the hook in environment variables:
 * KIA_HOOK_EVENT, KIA_TOOL_NAME, KIA_TOOL_ARGS (JSON), KIA_WORKSPACE.
 * Hook output is untrusted data and only appears in the denial reason.
 */
export async function runPreToolUseHooks(
  hooks: readonly HookDefinition[],
  context: HookContext,
): Promise<HookDecision> {
  for (const hook of hooks) {
    if (hook.event !== "pre_tool_use") continue;
    const result = await runProcess([hook.command, ...hook.args], {
      cwd: context.workspace,
      timeoutMs: hook.timeoutMs,
      signal: context.signal ?? new AbortController().signal,
      maxOutputChars: MAX_HOOK_OUTPUT,
      env: {
        KIA_HOOK_EVENT: "pre_tool_use",
        KIA_TOOL_NAME: context.tool,
        KIA_TOOL_ARGS: safeJson(context.args).slice(0, 2000),
        KIA_WORKSPACE: context.workspace,
      },
    });
    if (result.exitCode === 0 && !result.timedOut && !result.cancelled) continue;
    if (result.cancelled) {
      return { allowed: false, deniedBy: hook.source, reason: "The hook was cancelled." };
    }
    if (result.timedOut) {
      return {
        allowed: false,
        deniedBy: hook.source,
        reason: `A pre_tool_use hook timed out after ${hook.timeoutMs} ms.`,
      };
    }
    if (result.exitCode === 2) {
      const message = firstLine(result.stderr) || firstLine(result.stdout);
      return {
        allowed: false,
        deniedBy: hook.source,
        reason:
          message.length > 0 ? message : `Blocked by a pre_tool_use hook from ${hook.source}.`,
      };
    }
    return {
      allowed: false,
      deniedBy: hook.source,
      reason: `A pre_tool_use hook failed (exit code ${result.exitCode ?? "unknown"}).`,
    };
  }
  return { allowed: true, deniedBy: "", reason: "" };
}

function firstLine(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return line.length > 300 ? `${line.slice(0, 300)}...` : line;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "{}";
  } catch {
    return "{}";
  }
}
