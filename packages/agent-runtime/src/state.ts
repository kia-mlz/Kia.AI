/** Explicit agent states. See ALLOWED_TRANSITIONS for the legal moves. */
export type AgentState =
  | "idle"
  | "planning"
  | "waiting_for_model"
  | "waiting_for_permission"
  | "executing_tool"
  | "validating"
  | "recovering"
  | "completed"
  | "failed"
  | "cancelled";

export const ALLOWED_TRANSITIONS: Readonly<Record<AgentState, readonly AgentState[]>> = {
  idle: ["planning"],
  planning: ["waiting_for_model", "cancelled", "failed"],
  waiting_for_model: ["validating", "recovering", "cancelled", "failed"],
  recovering: ["waiting_for_model", "cancelled", "failed"],
  validating: ["waiting_for_model", "executing_tool", "completed", "cancelled", "failed"],
  executing_tool: [
    "waiting_for_permission",
    "executing_tool",
    "waiting_for_model",
    "validating",
    "cancelled",
    "failed",
  ],
  waiting_for_permission: ["executing_tool", "validating", "cancelled", "failed"],
  completed: ["idle"],
  failed: ["idle"],
  cancelled: ["idle"],
};

export const TERMINAL_STATES: readonly AgentState[] = ["completed", "failed", "cancelled"];

export function isTerminalState(state: AgentState): boolean {
  return TERMINAL_STATES.includes(state);
}

export function canTransition(from: AgentState, to: AgentState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export class InvalidStateTransitionError extends Error {
  readonly from: AgentState;
  readonly to: AgentState;

  constructor(from: AgentState, to: AgentState) {
    super(`Invalid agent state transition: ${from} -> ${to}`);
    this.name = "InvalidStateTransitionError";
    this.from = from;
    this.to = to;
  }
}
