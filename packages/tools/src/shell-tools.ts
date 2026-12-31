import { resolve } from "node:path";
import { err, ok } from "@kia/shared";
import { runProcess } from "./process.ts";
import { errorOutcome, type KiaTool, okOutcome, optionalNumber, requireString } from "./types.ts";

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_CHARS = 12_000;

export const runCommandTool: KiaTool = {
  name: "run_command",
  description:
    "Run a shell command in the workspace. Subject to the permission mode, a deny list, a timeout, and output limits.",
  action: "execute",
  timeoutMs: 130_000,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Shell command to run in the workspace root." },
      timeout_ms: { type: "number", description: "Timeout in ms (default 30000, max 120000)." },
    },
    required: ["command"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const command = requireString(input, "command");
    if (!command.ok) return Promise.resolve(err({ code: "invalid_path", message: command.error }));
    return Promise.resolve(
      ok({
        tool: "run_command",
        action: "execute",
        command: command.value,
        path: resolve(workspace),
      }),
    );
  },
  async execute(input, context) {
    const commandArg = requireString(input, "command");
    if (!commandArg.ok) return errorOutcome(commandArg.error);
    const timeoutArg = optionalNumber(input, "timeout_ms", { min: 100, max: 120_000 });
    if (!timeoutArg.ok) return errorOutcome(timeoutArg.error);
    const timeoutMs = Math.min(timeoutArg.value ?? DEFAULT_COMMAND_TIMEOUT_MS, 120_000);
    const result = await runProcess(["sh", "-c", commandArg.value], {
      cwd: context.workspace,
      timeoutMs,
      signal: context.signal,
      maxOutputChars: MAX_OUTPUT_CHARS,
    });
    if (result.cancelled) return errorOutcome("Command was cancelled.");
    if (result.timedOut) {
      return errorOutcome(
        `Command timed out after ${timeoutMs} ms.${result.stdout ? `\nPartial output:\n${result.stdout}` : ""}`,
      );
    }
    const parts: string[] = [];
    if (result.stdout.length > 0) parts.push(result.stdout.trimEnd());
    if (result.stderr.length > 0) parts.push(`[stderr]\n${result.stderr.trimEnd()}`);
    if (result.truncated) parts.push("[output was cut at the size limit]");
    const status = result.exitCode === 0 ? "ok" : "error";
    const header = `[${status}: exit code ${result.exitCode ?? "unknown"}]`;
    const body = parts.join("\n");
    const text = body.length > 0 ? `${header}\n${body}` : header;
    if (status === "ok") return okOutcome(text);
    return errorOutcome(text);
  },
};
