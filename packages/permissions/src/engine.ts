import { checkCommand } from "./command.ts";
import { isSecretPath } from "./path.ts";
import type { PermissionDecision, PermissionMode, PermissionRequest } from "./types.ts";

export interface PermissionEngineOptions {
  /** Workspace root. Tools must resolve paths inside it before asking. */
  workspace: string;
  mode: PermissionMode;
}

/**
 * Decides `allow`, `ask`, or `deny` for one tool call from the mode, the
 * action, the resolved path, and the command rules. It makes no I/O.
 */
export class PermissionEngine {
  readonly workspace: string;
  mode: PermissionMode;

  constructor(options: PermissionEngineOptions) {
    this.workspace = options.workspace;
    this.mode = options.mode;
  }

  decide(request: PermissionRequest): PermissionDecision {
    if (request.path && isSecretPath(request.path)) {
      return deny("secret_file", "Secret files (.env, keys, credentials) are protected.");
    }
    if (request.action === "read") {
      if (this.mode === "suggest") {
        return allow("mode_allow", "Reads are allowed in Suggest mode.");
      }
      return allow("mode_allow", "Reads inside the workspace are allowed.");
    }
    if (request.action === "write") {
      switch (this.mode) {
        case "suggest":
          return deny(
            "mode_suggest",
            "Suggest mode proposes file changes but does not write them.",
          );
        case "ask":
          return ask("needs_approval", "Writing a file needs approval.");
        case "auto-edit":
          return allow(
            "mode_allow",
            "File writes inside the workspace are allowed in Auto-Edit mode.",
          );
        case "full-auto":
          return allow(
            "mode_allow",
            "File writes inside the workspace are allowed in Full-Auto mode.",
          );
      }
    }
    // execute
    if (request.command === undefined) {
      return deny("dangerous_command", "The command is missing.");
    }
    const check = checkCommand(request.command, this.mode);
    return { decision: check.decision, code: check.code, reason: check.reason };
  }
}

function allow(code: PermissionDecision["code"], reason: string): PermissionDecision {
  return { decision: "allow", code, reason };
}

function ask(code: PermissionDecision["code"], reason: string): PermissionDecision {
  return { decision: "ask", code, reason };
}

function deny(code: PermissionDecision["code"], reason: string): PermissionDecision {
  return { decision: "deny", code, reason };
}
