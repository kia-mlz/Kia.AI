import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { err, ok, type Result } from "@kia/shared";

export type PathErrorCode = "invalid_path" | "outside_workspace";

export interface PathError {
  code: PathErrorCode;
  message: string;
}

/** True when `child` is the same as `parent` or sits inside it. */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  if (rel === "") return true;
  return !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
}

/**
 * Resolve a user- or model-supplied path against the workspace. Rejects null
 * bytes, paths that escape the workspace, and symlinks that point outside it.
 * Returns an absolute path inside the workspace (which may not exist yet).
 */
export async function resolveWorkspacePath(
  workspace: string,
  input: string,
): Promise<Result<string, PathError>> {
  if (typeof input !== "string" || input.length === 0 || input.includes("\0")) {
    return err({ code: "invalid_path", message: "The path is empty or invalid." });
  }
  const root = resolve(workspace);
  const target = resolve(root, input);
  if (!isInside(root, target)) {
    return err({
      code: "outside_workspace",
      message: `The path is outside the workspace: ${input}`,
    });
  }

  // Real-path check: the nearest existing ancestor must still be inside the
  // real workspace. This blocks a symlink inside the workspace that points out.
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    // Workspace itself is missing. Fall back to the logical path check above.
    return ok(target);
  }
  let probe = target;
  while (true) {
    try {
      await lstat(probe);
      break;
    } catch {
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  try {
    const realProbe = await realpath(probe);
    if (!isInside(realRoot, realProbe)) {
      return err({
        code: "outside_workspace",
        message: `The path leads outside the workspace through a link: ${input}`,
      });
    }
    if (probe !== target) {
      const suffix = relative(probe, target);
      const realTarget = join(realProbe, suffix);
      if (!isInside(realRoot, realTarget)) {
        return err({
          code: "outside_workspace",
          message: `The path is outside the workspace: ${input}`,
        });
      }
    }
  } catch {
    // A broken link or unreadable ancestor. Treat as outside if it is a link.
    try {
      const stats = await lstat(probe);
      if (stats.isSymbolicLink()) {
        return err({
          code: "outside_workspace",
          message: `The path is a link that cannot be resolved safely: ${input}`,
        });
      }
    } catch {
      // Ignore: logical check above already passed.
    }
  }
  return ok(target);
}

const SECRET_NAMES = new Set([
  ".env",
  ".npmrc",
  ".netrc",
  ".pypirc",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".git-credentials",
  "credentials.json",
  "secrets.json",
]);

const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".kube"]);
const SECRET_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore"];

/**
 * True for files that commonly hold secrets. Reads and writes to these are
 * denied inside the workspace, except for `.env.example`.
 */
export function isSecretPath(path: string): boolean {
  const parts = resolve(path).split(sep);
  const name = basename(path).toLowerCase();
  if (name === ".env.example" || name.endsWith(".env.example")) return false;
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) return true;
  if (SECRET_NAMES.has(name)) return true;
  if (SECRET_EXTENSIONS.some((ext) => name.endsWith(ext))) return true;
  return parts.some((part) => SECRET_DIRS.has(part.toLowerCase()));
}
