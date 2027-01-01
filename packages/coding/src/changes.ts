import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isSecretPath, resolveWorkspacePath } from "@kia/permissions";
import { err, ok, type Result } from "@kia/shared";
import { type FileChangePreview, unifiedDiff } from "./diff.ts";

export type ChangeErrorCode =
  | "invalid_path"
  | "outside_workspace"
  | "secret_file"
  | "invalid_edit"
  | "file_too_large"
  | "approval_required"
  | "conflict"
  | "write_failed";

export class ChangeError extends Error {
  readonly code: ChangeErrorCode;

  constructor(code: ChangeErrorCode, message: string) {
    super(message);
    this.name = "ChangeError";
    this.code = code;
  }
}

export type ChangeRequest =
  | { kind: "write"; path: string; content: string }
  | { kind: "edit"; path: string; oldString: string; newString: string; replaceAll?: boolean };

/** One reviewed file change: what it was, what it will be, and a diff. */
export interface ProposedChange {
  /** Path relative to the workspace. */
  path: string;
  absolutePath: string;
  kind: "create" | "modify" | "unchanged";
  preview: FileChangePreview;
  /** Hash of the file when the change was prepared. Null for a new file. */
  beforeHash: string | null;
  afterHash: string;
}

export interface AppliedChange {
  path: string;
  kind: "create" | "modify";
  additions: number;
  deletions: number;
}

const MAX_FILE_CHARS = 1_000_000;

function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function readExisting(path: string): Promise<string | null> {
  const info = await stat(path).catch(() => undefined);
  if (!info) return null;
  if (!info.isFile()) throw new ChangeError("invalid_path", `Not a file: ${path}`);
  if (info.size > MAX_FILE_CHARS) {
    throw new ChangeError("file_too_large", `File is too large to change safely: ${path}`);
  }
  return readFile(path, "utf8");
}

function applyEdit(before: string, request: Extract<ChangeRequest, { kind: "edit" }>): string {
  if (request.oldString.length === 0) {
    throw new ChangeError("invalid_edit", "The old text must not be empty.");
  }
  if (request.oldString === request.newString) {
    throw new ChangeError("invalid_edit", "The old text and the new text are the same.");
  }
  const parts = before.split(request.oldString);
  const occurrences = parts.length - 1;
  if (occurrences === 0) {
    throw new ChangeError("invalid_edit", `The old text was not found in ${request.path}.`);
  }
  if (occurrences > 1 && !request.replaceAll) {
    throw new ChangeError(
      "invalid_edit",
      `The old text occurs ${occurrences} times in ${request.path}. Add more context or use replace_all.`,
    );
  }
  return request.replaceAll
    ? parts.join(request.newString)
    : before.replace(request.oldString, () => request.newString);
}

/**
 * Prepare a change set: check every path, compute before and after text and a
 * unified diff. All-or-nothing: one invalid request fails the whole set.
 * Nothing is written.
 */
export async function proposeChanges(
  workspace: string,
  requests: readonly ChangeRequest[],
): Promise<Result<ProposedChange[], ChangeError>> {
  const proposed: ProposedChange[] = [];
  try {
    for (const request of requests) {
      const resolved = await resolveWorkspacePath(workspace, request.path);
      if (!resolved.ok) {
        return err(
          new ChangeError(
            resolved.error.code === "outside_workspace" ? "outside_workspace" : "invalid_path",
            resolved.error.message,
          ),
        );
      }
      const absolutePath = resolved.value;
      if (isSecretPath(absolutePath)) {
        return err(new ChangeError("secret_file", `Secret files are protected: ${request.path}`));
      }
      const before = await readExisting(absolutePath);
      let after: string;
      if (request.kind === "write") {
        if (request.content.length > MAX_FILE_CHARS) {
          return err(
            new ChangeError("file_too_large", `New content is too large for ${request.path}.`),
          );
        }
        after = request.content;
      } else {
        if (before === null) {
          return err(new ChangeError("invalid_edit", `File not found: ${request.path}`));
        }
        after = applyEdit(before, request);
      }
      const preview = unifiedDiff(request.path.replace(/^\.\//, ""), before, after);
      proposed.push({
        path: preview.path,
        absolutePath,
        kind: preview.kind,
        preview,
        beforeHash: before === null ? null : hashText(before),
        afterHash: hashText(after),
      });
    }
    return ok(proposed);
  } catch (cause) {
    if (cause instanceof ChangeError) return err(cause);
    return err(
      new ChangeError("write_failed", cause instanceof Error ? cause.message : String(cause)),
    );
  }
}

/**
 * Apply a proposed change set. Needs `approved: true` from the user. Before
 * any write, every file is checked again: if a file changed since the preview
 * (or appeared where a new file was planned), nothing is written and a
 * `conflict` error is returned. User edits are never overwritten silently.
 */
export async function applyChanges(
  workspace: string,
  changes: readonly ProposedChange[],
  options: { approved: boolean },
): Promise<Result<AppliedChange[], ChangeError>> {
  if (options.approved !== true) {
    return err(new ChangeError("approval_required", "The change set needs the user's approval."));
  }
  const toWrite: ProposedChange[] = [];
  for (const change of changes) {
    if (change.kind === "unchanged") continue;
    const resolved = await resolveWorkspacePath(workspace, change.path);
    if (!resolved.ok || resolved.value !== change.absolutePath) {
      return err(
        new ChangeError(
          "outside_workspace",
          `The path changed or left the workspace: ${change.path}`,
        ),
      );
    }
    if (isSecretPath(resolved.value)) {
      return err(new ChangeError("secret_file", `Secret files are protected: ${change.path}`));
    }
    const current = await readExisting(resolved.value).catch(() => null);
    const currentHash = current === null ? null : hashText(current);
    if (currentHash !== change.beforeHash) {
      return err(
        new ChangeError(
          "conflict",
          `The file changed after the preview: ${change.path}. Prepare the change again.`,
        ),
      );
    }
    toWrite.push(change);
  }
  const applied: AppliedChange[] = [];
  try {
    for (const change of toWrite) {
      await mkdir(dirname(change.absolutePath), { recursive: true });
      const current = await readExisting(change.absolutePath).catch(() => null);
      const currentHash = current === null ? null : hashText(current);
      if (currentHash !== change.beforeHash) {
        return err(new ChangeError("conflict", `The file changed while applying: ${change.path}.`));
      }
      await writeFile(change.absolutePath, change.preview.after, "utf8");
      applied.push({
        path: change.path,
        kind: change.kind === "create" ? "create" : "modify",
        additions: change.preview.additions,
        deletions: change.preview.deletions,
      });
    }
    return ok(applied);
  } catch (cause) {
    return err(
      new ChangeError("write_failed", cause instanceof Error ? cause.message : String(cause)),
    );
  }
}
