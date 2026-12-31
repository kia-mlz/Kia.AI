import type { PermissionDecision } from "./types.ts";

/** Commands that are always denied, in every mode. */
const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\bsudo\b/, reason: "sudo can change system state" },
  { pattern: /\b(?:su|doas)\s/, reason: "switching users is not allowed" },
  { pattern: /\bmkfs\b/, reason: "formatting a disk destroys data" },
  { pattern: /\bdd\s+if=/, reason: "raw disk writes are not allowed" },
  { pattern: /\bdiskutil\b/, reason: "disk management is not allowed" },
  { pattern: /\b(?:shutdown|reboot|halt|poweroff)\b/, reason: "power control is not allowed" },
  {
    pattern: /\brm\s+[^\n]*(?:-rf|-fr|-r\s+-f)[^\n]*\s(?:\/|~|\$HOME)(?:\s|\/|$)/,
    reason: "recursive delete of the root or home directory",
  },
  {
    pattern: /\brm\s+[^\n]*-[a-z]*r[a-z]*f[a-z]*\s+\/(?:\s|$)/,
    reason: "recursive delete of the root directory",
  },
  {
    pattern: /\bchmod\s+(?:-R\s+)?777\s+\/(?:\s|$)/,
    reason: "changing root permissions is not allowed",
  },
  {
    pattern: /\bchown\s+(?:-R\s+)?[^\s]+\s+\/(?:\s|$)/,
    reason: "changing root ownership is not allowed",
  },
  {
    pattern: /(?:curl|wget|fetch)\b[^\n]*\|\s*(?:sh|bash|zsh|fish)\b/,
    reason: "piping a download into a shell is not allowed",
  },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: "fork bomb pattern" },
  { pattern: /\bgit\s+push\b[^\n]*\s(?:--force|-f)(?:\s|$)/, reason: "force push is not allowed" },
  { pattern: /\bgit\s+push\b[^\n]*--force-with-lease/, reason: "force push is not allowed" },
  {
    pattern: /\b(?:launchctl|defaults\s+write|csrutil|nvram|systemsetup)\b/,
    reason: "changing system settings is not allowed",
  },
  { pattern: /\bkill\s+-9\s+1\b/, reason: "killing the init process is not allowed" },
  {
    pattern:
      /(?:>>?|\btee\b)\s*(?:\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/System\/|\/Library\/|~\/\.ssh)/,
    reason: "writing to a system location is not allowed",
  },
  {
    pattern: /(?:^|[;&|]\s*)(?:curl|wget)\b[^\n]*\s-o\s+\/(?:etc|usr|bin|sbin|System)\//,
    reason: "writing a download to a system location is not allowed",
  },
  {
    pattern:
      /(?:^|\s)(?:python|python3|node|bun|ruby|perl|sh|bash|zsh)\s+[^\n]*-[ce]\s*[^\n]*\b(?:process\.exit|os\.system|subprocess|child_process|exec)\b/,
    reason: "inline scripts that run commands are not allowed",
  },
];

/**
 * Commands that may run without approval in Auto-Edit mode. Each entry is
 * matched against the start of the trimmed command. No shell operators allowed.
 */
const AUTO_EDIT_ALLOWLIST: RegExp[] = [
  /^git\s+(?:status|diff|log|branch|show|rev-parse)\b/,
  /^ls\b/,
  /^pwd$/,
  /^cat\b/,
  /^head\b/,
  /^tail\b/,
  /^wc\b/,
  /^find\b/,
  /^rg\b/,
  /^grep\b/,
  /^bun\s+(?:test|run|--version)\b/,
  /^node\s+--version$/,
  /^tsc\b/,
  /^biome\b/,
];

const SHELL_OPERATOR = /[|&;<>`$(){}]|\$\{/;

export interface CommandCheck {
  decision: PermissionDecision["decision"];
  code: PermissionDecision["code"];
  reason: string;
}

/**
 * Decide whether a shell command may run in the given mode. The deny list
 * catches clear dangers only. It is not a sandbox: the workspace boundary,
 * timeout, and process limits do the real containment.
 */
export function checkCommand(command: string, mode: string): CommandCheck {
  const trimmed = command.trim();
  if (trimmed.length === 0) {
    return { decision: "deny", code: "dangerous_command", reason: "The command is empty." };
  }
  for (const rule of DANGEROUS_PATTERNS) {
    if (rule.pattern.test(trimmed)) {
      return {
        decision: "deny",
        code: "dangerous_command",
        reason: `The command was blocked: ${rule.reason}.`,
      };
    }
  }
  if (trimmed.includes("\0") || trimmed.includes("\n")) {
    return {
      decision: "deny",
      code: "dangerous_command",
      reason: "Multi-line or null-byte commands are not allowed.",
    };
  }
  if (mode === "suggest") {
    return {
      decision: "deny",
      code: "mode_suggest",
      reason: "Suggest mode proposes commands but does not run them.",
    };
  }
  if (mode === "auto-edit") {
    if (SHELL_OPERATOR.test(trimmed)) {
      return {
        decision: "ask",
        code: "needs_approval",
        reason: "Commands with shell operators need approval in Auto-Edit mode.",
      };
    }
    if (AUTO_EDIT_ALLOWLIST.some((pattern) => pattern.test(trimmed))) {
      return {
        decision: "allow",
        code: "mode_allow",
        reason: "Read-only command in Auto-Edit mode.",
      };
    }
    return {
      decision: "ask",
      code: "needs_approval",
      reason: "This command needs approval in Auto-Edit mode.",
    };
  }
  if (mode === "full-auto") {
    return { decision: "allow", code: "mode_allow", reason: "Allowed in Full-Auto mode." };
  }
  return {
    decision: "ask",
    code: "needs_approval",
    reason: "Running a command needs approval.",
  };
}
