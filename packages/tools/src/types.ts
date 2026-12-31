import type { ToolOutcome } from "@kia/agent-runtime";
import type { PathError, PermissionEngine, PermissionRequest, ToolAction } from "@kia/permissions";
import type { JsonSchema } from "@kia/providers";
import type { Result } from "@kia/shared";

export interface ToolContext {
  workspace: string;
  signal: AbortSignal;
  engine: PermissionEngine;
}

/** One tool with its metadata, permission plan, and implementation. */
export interface KiaTool {
  name: string;
  description: string;
  parameters: JsonSchema;
  action: ToolAction;
  /** Hard timeout for one call, in milliseconds. */
  timeoutMs: number;
  /**
   * Resolve the permission request before execution. Path tools resolve and
   * check their target here, so a path outside the workspace becomes a denial
   * before the tool body runs.
   */
  permission(
    input: Record<string, unknown>,
    workspace: string,
  ): Promise<Result<PermissionRequest, PathError>>;
  execute(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome>;
}

export function okOutcome(output: string): ToolOutcome {
  return { status: "ok", output };
}

export function errorOutcome(message: string): ToolOutcome {
  return { status: "error", message };
}

export function requireString(input: Record<string, unknown>, key: string): Result<string, string> {
  const value = input[key];
  if (typeof value !== "string") return { ok: false, error: `Argument "${key}" must be a string.` };
  return { ok: true, value };
}

export function optionalString(
  input: Record<string, unknown>,
  key: string,
): Result<string | undefined, string> {
  const value = input[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false, error: `Argument "${key}" must be a string.` };
  return { ok: true, value };
}

export function optionalNumber(
  input: Record<string, unknown>,
  key: string,
  options: { min: number; max: number },
): Result<number | undefined, string> {
  const value = input[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `Argument "${key}" must be a number.` };
  }
  if (value < options.min || value > options.max) {
    return {
      ok: false,
      error: `Argument "${key}" must be between ${options.min} and ${options.max}.`,
    };
  }
  return { ok: true, value: Math.floor(value) };
}

export function optionalBoolean(
  input: Record<string, unknown>,
  key: string,
): Result<boolean | undefined, string> {
  const value = input[key];
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== "boolean") {
    return { ok: false, error: `Argument "${key}" must be a boolean.` };
  }
  return { ok: true, value };
}
