import { lstat, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

/** Directories skipped by project search and inspection. */
export const SKIPPED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".idea",
  ".turbo",
]);

export interface WalkOptions {
  /** Maximum number of files to yield. Defaults to 2000. */
  maxFiles?: number;
  /** Maximum directory depth below the root. Defaults to 8. */
  maxDepth?: number;
  /** Include dotfiles and dot-directories. Defaults to false. */
  includeHidden?: boolean;
}

/**
 * Walk regular files under `root`, depth-first, in sorted order. Skips
 * symlinks and heavy directories such as node_modules and .git.
 */
export async function* walkFiles(
  root: string,
  options: WalkOptions = {},
): AsyncGenerator<{ abs: string; rel: string }> {
  const maxFiles = options.maxFiles ?? 2000;
  const maxDepth = options.maxDepth ?? 8;
  const includeHidden = options.includeHidden ?? false;
  let yielded = 0;
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let entries: Array<{ name: string; isDirectory: boolean; isFile: boolean }>;
    try {
      const raw = await readdir(current.dir, { withFileTypes: true });
      entries = raw.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isFile: entry.isFile(),
      }));
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") && !includeHidden) continue;
      const abs = join(current.dir, entry.name);
      const rel = relative(root, abs).split(sep).join("/");
      if (entry.isDirectory) {
        if (SKIPPED_DIRS.has(entry.name)) continue;
        if (current.depth + 1 <= maxDepth) stack.push({ dir: abs, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile) continue;
      yield { abs, rel };
      yielded++;
      if (yielded >= maxFiles) return;
    }
  }
}

/** True when the path is a regular file (and not a symlink). */
export async function isRegularFile(path: string): Promise<boolean> {
  try {
    const stats = await lstat(path);
    return stats.isFile();
  } catch {
    return false;
  }
}
