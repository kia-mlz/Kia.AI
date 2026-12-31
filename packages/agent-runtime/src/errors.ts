export type AgentErrorCode =
  | "cancelled"
  | "timeout"
  | "max_steps"
  | "max_tool_calls"
  | "max_retries"
  | "provider_error"
  | "empty_response"
  | "tool_failed"
  | "internal";

export interface AgentErrorInit {
  code: AgentErrorCode;
  message: string;
  detail?: string;
  recovery?: string;
}

/** An agent-level failure with a stable code and a recovery hint. */
export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly detail: string | undefined;
  readonly recovery: string;

  constructor(init: AgentErrorInit) {
    super(init.message);
    this.name = "AgentError";
    this.code = init.code;
    this.detail = init.detail;
    this.recovery = init.recovery ?? DEFAULT_RECOVERY[init.code];
  }
}

const DEFAULT_RECOVERY: Record<AgentErrorCode, string> = {
  cancelled: "Send the request again when you are ready.",
  timeout: "Try a smaller task or a smaller model, or increase the time limit.",
  max_steps: "Split the task into smaller parts or raise the step limit in settings.",
  max_tool_calls: "Split the task into smaller parts or raise the tool-call limit in settings.",
  max_retries: "The model server kept failing. Check that it is running, then try again.",
  provider_error: "Check the model server and the selected model, then try again.",
  empty_response: "Try again, or rephrase the task.",
  tool_failed: "Read the tool error, fix the cause, then try again.",
  internal: "Check the application log for details.",
};
