import { resolve } from "node:path";
import type { PathError, PermissionRequest } from "@kia/permissions";
import { ok, type Result } from "@kia/shared";
import { errorOutcome, type KiaTool, okOutcome, optionalNumber, optionalString } from "@kia/tools";
import { detectTestCommands, runTestCommand, summarizeTestOutput } from "./tests.ts";

/**
 * Agent tool that detects and runs the project's test command. It asks the
 * permission engine through the normal registry path, using the detected
 * command text (for example `bun run test`).
 */
export const runTestsTool: KiaTool = {
  name: "run_tests",
  description:
    "Detect the project test command (test, typecheck, lint, build, check, pytest, cargo test) and run it. Returns the exit status, output, and pass/fail counts.",
  action: "execute",
  timeoutMs: 130_000,
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: 'Optional command name to run, for example "test" or "typecheck".',
      },
      timeout_ms: { type: "number", description: "Timeout in ms (default 120000, max 120000)." },
    },
    additionalProperties: false,
  },
  permission: async (input, workspace): Promise<Result<PermissionRequest, PathError>> => {
    const nameArg = optionalString(input, "name");
    const requested = nameArg.ok ? nameArg.value : undefined;
    const commands = await detectTestCommands(workspace);
    const selected = requested ? commands.find((c) => c.name === requested) : commands[0];
    // When nothing is detected, ask the policy about a harmless no-op so the
    // tool can return a clear "no tests" message.
    const command = selected?.command ?? "bun test";
    return ok({ tool: "run_tests", action: "execute", command, path: resolve(workspace) });
  },
  async execute(input, context) {
    const nameArg = optionalString(input, "name");
    if (!nameArg.ok) return errorOutcome(nameArg.error);
    const timeoutArg = optionalNumber(input, "timeout_ms", { min: 1000, max: 120_000 });
    if (!timeoutArg.ok) return errorOutcome(timeoutArg.error);
    const commands = await detectTestCommands(context.workspace);
    const selected = nameArg.value ? commands.find((c) => c.name === nameArg.value) : commands[0];
    if (!selected) {
      return okOutcome(
        nameArg.value
          ? `No test command named "${nameArg.value}" was found.`
          : "No test commands were found in this project.",
      );
    }
    const result = await runTestCommand(context.workspace, selected, {
      timeoutMs: timeoutArg.value ?? 120_000,
      signal: context.signal,
    });
    const summary = summarizeTestOutput(result.output);
    const counts: string[] = [];
    if (summary.passed !== undefined) counts.push(`${summary.passed} passed`);
    if (summary.failed !== undefined) counts.push(`${summary.failed} failed`);
    const header = `[${result.ok ? "passed" : result.timedOut ? "timed out" : "failed"}: exit code ${result.exitCode ?? "unknown"}, ${result.durationMs} ms] ${selected.command}`;
    const text = [
      header,
      ...(counts.length > 0 ? [`Summary: ${counts.join(", ")}`] : []),
      result.output,
    ]
      .filter((part) => part.length > 0)
      .join("\n");
    return result.ok ? okOutcome(text) : errorOutcome(text);
  },
};

export const CODING_TOOLS: readonly KiaTool[] = [runTestsTool];
