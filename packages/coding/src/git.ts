import { resolve } from "node:path";
import { isSecretPath } from "@kia/permissions";
import { err, ok, type Result } from "@kia/shared";
import { runProcess } from "@kia/tools";

export interface GitStatusEntry {
  /** Index (staged) status letter: M, A, D, R, ? ... */
  index: string;
  /** Worktree status letter. */
  worktree: string;
  path: string;
}

export interface GitStatus {
  branch: string;
  entries: GitStatusEntry[];
  clean: boolean;
}

export interface GitCommitResult {
  hash: string;
  message: string;
  files: string[];
}

const GIT_TIMEOUT_MS = 20_000;

/** Branch names: clear rules from git check-ref-format, without regex tricks. */
export function isValidBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 200) return false;
  if (name === "@" || name === "HEAD") return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.startsWith("-") || name.endsWith("."))
    return false;
  if (name.endsWith(".lock") || name.includes("..") || name.includes("//") || name.includes("/."))
    return false;
  if (
    name
      .split("/")
      .some((part) => part.length === 0 || part.startsWith(".") || part.endsWith(".lock"))
  ) {
    return false;
  }
  return true;
}

/**
 * A deterministic commit message suggestion from the changed files. It is
 * only a starting point: the user may edit or replace it.
 */
export function suggestCommitMessage(entries: readonly GitStatusEntry[]): string {
  if (entries.length === 0) return "";
  const paths = entries.map((e) => e.path);
  const only = (test: (p: string) => boolean): boolean => paths.every(test);
  const added = entries.filter(
    (e) => e.index === "A" || e.index === "?" || e.worktree === "?",
  ).length;
  const deleted = entries.filter((e) => e.index === "D" || e.worktree === "D").length;
  const modified = entries.length - added - deleted;

  let scope = "chore";
  if (only((p) => p.startsWith("docs/") || p.endsWith(".md"))) scope = "docs";
  else if (only((p) => p.includes(".test.") || p.includes("/test/"))) scope = "test";
  else if (only((p) => p.startsWith(".github/"))) scope = "ci";
  else if (added > 0 && modified === 0 && deleted === 0) scope = "feat";
  else if (added === 0 && modified > 0) scope = "update";

  const counts: string[] = [];
  if (added > 0) counts.push(`${added} added`);
  if (modified > 0) counts.push(`${modified} modified`);
  if (deleted > 0) counts.push(`${deleted} deleted`);
  const shown = paths.slice(0, 3).join(", ");
  const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
  return `${scope}: ${counts.join(", ")} (${shown}${more})`;
}

/**
 * Git operations for one workspace. Every call runs `git` directly with a
 * fixed argument list, never through a shell. Nothing here pushes, force
 * pushes, or resets.
 */
export class GitWorkspace {
  readonly workspace: string;

  constructor(workspace: string) {
    this.workspace = resolve(workspace);
  }

  async status(): Promise<Result<GitStatus, string>> {
    const branch = await this.currentBranch();
    if (!branch.ok) return branch;
    const result = await this.run(["status", "--porcelain=v1", "--branch"]);
    if (!result.ok) return result;
    const entries: GitStatusEntry[] = [];
    for (const line of result.value.split(/\r?\n/)) {
      if (line.startsWith("## ") || line.length < 3) continue;
      const index = line[0] ?? " ";
      const worktree = line[1] ?? " ";
      let path = line.slice(3);
      // Renames show as "old -> new". Keep the new path.
      const arrow = path.lastIndexOf(" -> ");
      if (arrow >= 0) path = path.slice(arrow + 4);
      entries.push({ index, worktree, path });
    }
    return ok({ branch: branch.value, entries, clean: entries.length === 0 });
  }

  async currentBranch(): Promise<Result<string, string>> {
    const result = await this.run(["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!result.ok) return result;
    return ok(result.value.trim());
  }

  async branches(): Promise<Result<string[], string>> {
    const result = await this.run(["branch", "--format=%(refname:short)"]);
    if (!result.ok) return result;
    return ok(
      result.value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    );
  }

  /** Create a branch and switch to it. Refuses an invalid or existing name. */
  async createBranch(name: string): Promise<Result<string, string>> {
    const check = validateBranch(name);
    if (check !== undefined) return err(check);
    const existing = await this.branches();
    if (!existing.ok) return existing;
    if (existing.value.includes(name)) return err(`Branch already exists: ${name}`);
    const result = await this.run(["switch", "-c", name]);
    if (!result.ok) return result;
    return ok(name);
  }

  async switchBranch(name: string): Promise<Result<string, string>> {
    const check = validateBranch(name);
    if (check !== undefined) return err(check);
    const result = await this.run(["switch", name]);
    if (!result.ok) return result;
    return ok(name);
  }

  /**
   * Stage and commit. Refuses an empty message, secret files in the change
   * set, and an empty commit. Does not push.
   */
  async commit(
    message: string,
    options: { paths?: string[] } = {},
  ): Promise<Result<GitCommitResult, string>> {
    const text = message.trim();
    if (text.length === 0) return err("The commit message is empty.");
    const before = await this.status();
    if (!before.ok) return before;
    if (before.value.entries.length === 0) return err("There is nothing to commit.");
    const secrets = before.value.entries.filter((entry) => isSecretPath(entry.path));
    if (secrets.length > 0) {
      return err(
        `A secret file is in the changes (${secrets.map((s) => s.path).join(", ")}). Add it to .gitignore and try again.`,
      );
    }
    const paths = options.paths ?? [];
    for (const path of paths) {
      if (path.startsWith("-") || path.includes("\0")) return err(`Invalid path: ${path}`);
    }
    const add = await this.run(["add", "-A", "--", ...(paths.length > 0 ? paths : ["."])]);
    if (!add.ok) return add;
    const staged = await this.run(["diff", "--cached", "--name-only"]);
    if (!staged.ok) return staged;
    const files = staged.value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (files.length === 0) return err("There is nothing staged to commit.");
    const commit = await this.run(["commit", "-m", text]);
    if (!commit.ok) return commit;
    const hash = await this.run(["rev-parse", "--short", "HEAD"]);
    if (!hash.ok) return hash;
    return ok({ hash: hash.value.trim(), message: text, files });
  }

  private async run(args: string[]): Promise<Result<string, string>> {
    const result = await runProcess(["git", ...args], {
      cwd: this.workspace,
      timeoutMs: GIT_TIMEOUT_MS,
      signal: new AbortController().signal,
      maxOutputChars: 20_000,
    });
    if (result.cancelled) return err("The git command was cancelled.");
    if (result.timedOut) return err("The git command timed out.");
    const combined = [result.stdout.trimEnd(), result.stderr.trimEnd()]
      .filter((part) => part.length > 0)
      .join("\n");
    if (result.exitCode !== 0) {
      if (combined.toLowerCase().includes("not a git repository")) {
        return err("The workspace is not a git repository.");
      }
      return err(
        combined.length > 0 ? combined : `git exited with code ${result.exitCode ?? "unknown"}.`,
      );
    }
    return ok(combined);
  }
}

function validateBranch(name: string): string | undefined {
  if (!isValidBranchName(name)) {
    return `Invalid branch name: "${name}". Use letters, numbers, dot, dash, underscore, and single slashes.`;
  }
  return undefined;
}
