export type PermissionMode = "suggest" | "ask" | "auto-edit" | "full-auto";

export const PERMISSION_MODES: readonly PermissionMode[] = [
  "suggest",
  "ask",
  "auto-edit",
  "full-auto",
];

export type ToolAction = "read" | "write" | "execute";

export type PermissionCode =
  | "mode_allow"
  | "needs_approval"
  | "mode_suggest"
  | "outside_workspace"
  | "secret_file"
  | "dangerous_command"
  | "invalid_path"
  | "already_approved";

export interface PermissionRequest {
  tool: string;
  action: ToolAction;
  /** Resolved absolute path inside the workspace, when the tool uses one. */
  path?: string;
  /** Shell command text for `execute` actions. */
  command?: string;
}

export interface PermissionDecision {
  decision: "allow" | "deny" | "ask";
  code: PermissionCode;
  reason: string;
}
