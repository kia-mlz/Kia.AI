import type { ToolCall, ToolSpec } from "@kia/providers";

/**
 * The runtime never imports the tools package. It only sees this contract.
 * A registry or test double implements it.
 */
export interface ToolInvoker {
  /** Tool specs that the model may call in this run. */
  specs(): ToolSpec[];
  /**
   * Execute a tool call. The runtime calls first with `approved: false`.
   * A tool that needs user approval returns `needs_permission`; the runtime
   * asks the permission gate, then calls again with `approved: true`.
   */
  execute(request: ToolExecutionRequest): Promise<ToolOutcome>;
}

export interface ToolExecutionRequest {
  call: ToolCall;
  approved: boolean;
  signal: AbortSignal;
}

export type ToolOutcome =
  | { status: "ok"; output: string }
  | { status: "needs_permission"; reason: string }
  | { status: "denied"; reason: string }
  | { status: "error"; message: string };

export type PermissionDecision = "allow" | "deny";

/** Asked by the runtime when a tool needs approval for one call. */
export type PermissionGate = (
  call: ToolCall,
  reason: string,
  signal: AbortSignal,
) => Promise<PermissionDecision>;

/** An empty invoker with no tools. */
export const NO_TOOLS: ToolInvoker = {
  specs: () => [],
  execute: async () => ({ status: "error", message: "No tools are registered." }),
};
