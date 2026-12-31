import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { PermissionCode, ToolAction } from "./types.ts";

export type AuditOutcome = "allowed" | "denied" | "asked" | "ok" | "error" | "needs_permission";

/** One audit record for a tool call or a permission decision. */
export interface AuditEntry {
  id: string;
  timestamp: string;
  tool: string;
  action: ToolAction;
  /** Path or command. Secrets are never stored; previews are capped. */
  target: string;
  decision: "allow" | "ask" | "deny";
  code: PermissionCode | string;
  reason: string;
  outcome: AuditOutcome;
  durationMs?: number;
}

export type AuditEntryInput = Omit<AuditEntry, "id" | "timestamp"> & {
  id?: string;
  timestamp?: string;
};

/** Where audit records go. SQLite storage implements this in a later phase. */
export interface AuditSink {
  record(entry: AuditEntryInput): void;
}

/** In-memory audit log for tests and short-lived sessions. */
export class InMemoryAuditLog implements AuditSink {
  private readonly items: AuditEntry[] = [];

  record(entry: AuditEntryInput): void {
    this.items.push(withDefaults(entry));
  }

  entries(): readonly AuditEntry[] {
    return this.items;
  }

  clear(): void {
    this.items.length = 0;
  }
}

/** Append-only JSON Lines file audit log. */
export class JsonlAuditLog implements AuditSink {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  record(entry: AuditEntryInput): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, `${JSON.stringify(withDefaults(entry))}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
}

/** Cap a target for the audit log so full file contents are never stored. */
export function auditTarget(value: string, maxChars = 200): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length <= maxChars ? singleLine : `${singleLine.slice(0, maxChars)}...`;
}

function withDefaults(entry: AuditEntryInput): AuditEntry {
  return {
    ...entry,
    id: entry.id ?? randomUUID(),
    timestamp: entry.timestamp ?? new Date().toISOString(),
  };
}
