import type { ToolExecutionRequest, ToolInvoker, ToolOutcome } from "@kia/agent-runtime";
import {
  type AuditSink,
  auditTarget,
  type PermissionDecision,
  PermissionEngine,
  type PermissionMode,
  type ToolAction,
} from "@kia/permissions";
import type { JsonSchema, ToolSpec } from "@kia/providers";
import {
  editFileTool,
  listDirectoryTool,
  readFileTool,
  searchContentTool,
  searchFilesTool,
  writeFileTool,
} from "./fs-tools.ts";
import { gitDiffTool, gitLogTool, gitStatusTool } from "./git-tools.ts";
import { inspectProjectTool } from "./project-tools.ts";
import { runCommandTool } from "./shell-tools.ts";
import type { KiaTool } from "./types.ts";

export interface ToolRegistryOptions {
  workspace: string;
  mode: PermissionMode;
  audit: AuditSink;
  /** Custom tool list. Defaults to the built-in tools. */
  tools?: KiaTool[];
  /** Output is cut to this many characters before it leaves the registry. */
  maxOutputChars?: number;
}

export const BUILTIN_TOOLS: readonly KiaTool[] = [
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirectoryTool,
  searchFilesTool,
  searchContentTool,
  runCommandTool,
  inspectProjectTool,
  gitStatusTool,
  gitDiffTool,
  gitLogTool,
];

/**
 * The bridge between the agent runtime and the tools. It validates arguments,
 * resolves the permission request, asks the PermissionEngine, enforces a
 * timeout, caps output, and writes an audit record for every call.
 *
 * The runtime calls `execute` with `approved: false` first. An `ask` decision
 * becomes `needs_permission`; after the user approves, the runtime calls again
 * with `approved: true`.
 */
export class ToolRegistry implements ToolInvoker {
  readonly engine: PermissionEngine;
  private readonly tools: Map<string, KiaTool>;
  private readonly audit: AuditSink;
  private readonly maxOutputChars: number;

  constructor(options: ToolRegistryOptions) {
    this.engine = new PermissionEngine({ workspace: options.workspace, mode: options.mode });
    this.tools = new Map((options.tools ?? BUILTIN_TOOLS).map((tool) => [tool.name, tool]));
    this.audit = options.audit;
    this.maxOutputChars = options.maxOutputChars ?? 20_000;
  }

  get mode(): PermissionMode {
    return this.engine.mode;
  }

  setMode(mode: PermissionMode): void {
    this.engine.mode = mode;
  }

  specs(): ToolSpec[] {
    return [...this.tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    }));
  }

  async execute(request: ToolExecutionRequest): Promise<ToolOutcome> {
    const { call, approved, signal } = request;
    const startedAt = Date.now();
    const tool = this.tools.get(call.name);
    if (!tool) {
      this.record(
        call.name,
        "read",
        "",
        denyDecision("invalid_path", `Unknown tool: ${call.name}`),
        "denied",
        startedAt,
      );
      return { status: "error", message: `Unknown tool: ${call.name}` };
    }
    const args = call.arguments ?? {};
    const validation = validateArguments(tool.parameters, args);
    if (validation) {
      this.record(
        tool.name,
        tool.action,
        auditTarget(JSON.stringify(args)),
        denyDecision("invalid_path", validation),
        "error",
        startedAt,
      );
      return { status: "error", message: validation };
    }

    const plan = await tool.permission(args, this.engine.workspace);
    if (!plan.ok) {
      const reason = plan.error.message;
      this.record(
        tool.name,
        tool.action,
        auditTarget(String(args.path ?? args.command ?? "")),
        denyDecision(
          plan.error.code === "outside_workspace" ? "outside_workspace" : "invalid_path",
          reason,
        ),
        "denied",
        startedAt,
      );
      return { status: "denied", reason };
    }
    const permission = plan.value;
    const target = auditTarget(permission.command ?? permission.path ?? JSON.stringify(args));
    const decision = this.engine.decide(permission);

    if (decision.decision === "deny") {
      this.record(tool.name, tool.action, target, decision, "denied", startedAt);
      return { status: "denied", reason: decision.reason };
    }
    if (decision.decision === "ask" && !approved) {
      this.record(tool.name, tool.action, target, decision, "needs_permission", startedAt);
      return { status: "needs_permission", reason: decision.reason };
    }
    if (signal.aborted) {
      return { status: "error", message: "The tool call was cancelled." };
    }

    const controller = new AbortController();
    let timedOut = false;
    const onAbort = (): void => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, tool.timeoutMs);

    let outcome: ToolOutcome;
    try {
      outcome = await tool.execute(args, {
        workspace: this.engine.workspace,
        signal: controller.signal,
        engine: this.engine,
      });
    } catch (cause) {
      outcome = {
        status: "error",
        message: cause instanceof Error ? cause.message : String(cause),
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }

    if (timedOut && outcome.status !== "ok") {
      outcome = {
        status: "error",
        message: `Tool "${tool.name}" timed out after ${tool.timeoutMs} ms.`,
      };
    }
    if (outcome.status === "ok") {
      outcome = { status: "ok", output: capOutput(outcome.output, this.maxOutputChars) };
      this.record(tool.name, tool.action, target, decision, "ok", startedAt);
    } else if (outcome.status === "error") {
      this.record(tool.name, tool.action, target, decision, "error", startedAt);
    }
    return outcome;
  }

  private record(
    tool: string,
    action: ToolAction,
    target: string,
    decision: PermissionDecision,
    outcome: "ok" | "denied" | "error" | "needs_permission",
    startedAt: number,
  ): void {
    this.audit.record({
      tool,
      action,
      target,
      decision: decision.decision,
      code: decision.code,
      reason: decision.reason,
      outcome,
      durationMs: Date.now() - startedAt,
    });
  }
}

function denyDecision(code: PermissionDecision["code"], reason: string): PermissionDecision {
  return { decision: "deny", code, reason };
}

function capOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n[output cut: ${text.length - maxChars} more characters]`;
}

/**
 * Minimal JSON-schema check for tool arguments: object with known keys,
 * required keys present, and simple type checks for declared properties.
 */
export function validateArguments(schema: JsonSchema, args: unknown): string | undefined {
  if (args === null || typeof args !== "object" || Array.isArray(args)) {
    return "Tool arguments must be an object.";
  }
  const record = args as Record<string, unknown>;
  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    if (!(key in record) || record[key] === undefined) {
      return `Missing required argument "${key}".`;
    }
  }
  for (const [key, value] of Object.entries(record)) {
    const property = properties[key];
    if (!property) {
      if (schema.additionalProperties === false) return `Unknown argument "${key}".`;
      continue;
    }
    const expected = property.type;
    if (expected === "string" && typeof value !== "string")
      return `Argument "${key}" must be a string.`;
    if (expected === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
      return `Argument "${key}" must be a number.`;
    }
    if (expected === "boolean" && typeof value !== "boolean") {
      return `Argument "${key}" must be a boolean.`;
    }
  }
  return undefined;
}
