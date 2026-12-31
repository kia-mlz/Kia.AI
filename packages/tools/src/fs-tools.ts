import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import type { ToolOutcome } from "@kia/agent-runtime";
import {
  isSecretPath,
  type PathError,
  type PermissionRequest,
  resolveWorkspacePath,
} from "@kia/permissions";
import { err, ok, type Result } from "@kia/shared";
import {
  errorOutcome,
  type KiaTool,
  okOutcome,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
} from "./types.ts";
import { isRegularFile, walkFiles } from "./walk.ts";

const MAX_READ_BYTES = 1_000_000;
const MAX_WRITE_CHARS = 1_000_000;

function pathPermission(
  tool: string,
  action: PermissionRequest["action"],
  workspace: string,
  input: string,
): Promise<Result<PermissionRequest, PathError>> {
  return resolveWorkspacePath(workspace, input).then((resolved) =>
    resolved.ok ? ok({ tool, action, path: resolved.value }) : err(resolved.error),
  );
}

function binaryCheck(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  return sample.includes(0);
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      if (current !== undefined) results.push(await fn(current));
    }
  });
  await Promise.all(workers);
  return results;
}

export const readFileTool: KiaTool = {
  name: "read_file",
  description:
    "Read a text file inside the workspace. Returns numbered lines. Use offset and limit for large files.",
  action: "read",
  timeoutMs: 10_000,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path relative to the workspace root." },
      offset: { type: "number", description: "First line to return (1-based)." },
      limit: { type: "number", description: "Maximum lines to return (default 400, max 2000)." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const path = requireString(input, "path");
    if (!path.ok) return Promise.resolve(err({ code: "invalid_path", message: path.error }));
    return pathPermission("read_file", "read", workspace, path.value);
  },
  async execute(input, context): Promise<ToolOutcome> {
    const pathArg = requireString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const offsetArg = optionalNumber(input, "offset", { min: 1, max: 10_000_000 });
    if (!offsetArg.ok) return errorOutcome(offsetArg.error);
    const limitArg = optionalNumber(input, "limit", { min: 1, max: 2000 });
    if (!limitArg.ok) return errorOutcome(limitArg.error);
    const resolved = await resolveWorkspacePath(context.workspace, pathArg.value);
    if (!resolved.ok) return errorOutcome(resolved.error.message);
    const info = await stat(resolved.value).catch(() => undefined);
    if (!info) return errorOutcome(`File not found: ${pathArg.value}`);
    if (!info.isFile()) return errorOutcome(`Not a file: ${pathArg.value}`);
    if (info.size > MAX_READ_BYTES) {
      return errorOutcome(
        `File is too large to read (${info.size} bytes; limit ${MAX_READ_BYTES}). Use search_content instead.`,
      );
    }
    const buf = await readFile(resolved.value);
    if (binaryCheck(buf)) return errorOutcome(`File looks binary: ${pathArg.value}`);
    const lines = buf.toString("utf8").split(/\r?\n/);
    const start = (offsetArg.value ?? 1) - 1;
    const limit = limitArg.value ?? 400;
    const slice = lines.slice(start, start + limit);
    if (slice.length === 0)
      return okOutcome(`(no lines from ${start + 1}; file has ${lines.length} lines)`);
    const numbered = slice
      .map((line, i) => `${String(start + i + 1).padStart(5, " ")} | ${line}`)
      .join("\n");
    const total = lines.length;
    const shown = start + slice.length;
    const footer = shown < total ? `\n[showing lines ${start + 1}-${shown} of ${total}]` : "";
    return okOutcome(`File: ${pathArg.value}\n${numbered}${footer}`);
  },
};

export const writeFileTool: KiaTool = {
  name: "write_file",
  description: "Create or overwrite a text file inside the workspace. Parent folders are created.",
  action: "write",
  timeoutMs: 10_000,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path relative to the workspace root." },
      content: { type: "string", description: "Full file content." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const path = requireString(input, "path");
    if (!path.ok) return Promise.resolve(err({ code: "invalid_path", message: path.error }));
    return pathPermission("write_file", "write", workspace, path.value);
  },
  async execute(input, context) {
    const pathArg = requireString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const contentArg = requireString(input, "content");
    if (!contentArg.ok) return errorOutcome(contentArg.error);
    if (contentArg.value.length > MAX_WRITE_CHARS) {
      return errorOutcome(
        `Content is too large (${contentArg.value.length} chars; limit ${MAX_WRITE_CHARS}).`,
      );
    }
    const resolved = await resolveWorkspacePath(context.workspace, pathArg.value);
    if (!resolved.ok) return errorOutcome(resolved.error.message);
    await mkdir(dirname(resolved.value), { recursive: true });
    await writeFile(resolved.value, contentArg.value, "utf8");
    return okOutcome(`Wrote ${contentArg.value.length} characters to ${pathArg.value}.`);
  },
};

export const editFileTool: KiaTool = {
  name: "edit_file",
  description:
    "Replace an exact text block in a file inside the workspace. By default the old text must occur exactly once.",
  action: "write",
  timeoutMs: 10_000,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path relative to the workspace root." },
      old_string: { type: "string", description: "Exact text to find." },
      new_string: { type: "string", description: "Replacement text." },
      replace_all: { type: "boolean", description: "Replace every occurrence (default false)." },
    },
    required: ["path", "old_string", "new_string"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const path = requireString(input, "path");
    if (!path.ok) return Promise.resolve(err({ code: "invalid_path", message: path.error }));
    return pathPermission("edit_file", "write", workspace, path.value);
  },
  async execute(input, context) {
    const pathArg = requireString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const oldArg = requireString(input, "old_string");
    if (!oldArg.ok) return errorOutcome(oldArg.error);
    const newArg = requireString(input, "new_string");
    if (!newArg.ok) return errorOutcome(newArg.error);
    const allArg = optionalBoolean(input, "replace_all");
    if (!allArg.ok) return errorOutcome(allArg.error);
    if (oldArg.value.length === 0) return errorOutcome('Argument "old_string" must not be empty.');
    if (oldArg.value === newArg.value)
      return errorOutcome("The old text and the new text are the same.");
    const resolved = await resolveWorkspacePath(context.workspace, pathArg.value);
    if (!resolved.ok) return errorOutcome(resolved.error.message);
    const info = await stat(resolved.value).catch(() => undefined);
    if (!info?.isFile()) return errorOutcome(`File not found: ${pathArg.value}`);
    if (info.size > MAX_READ_BYTES)
      return errorOutcome(`File is too large to edit: ${pathArg.value}`);
    const original = await readFile(resolved.value, "utf8");
    const count = countOccurrences(original, oldArg.value);
    if (count === 0) return errorOutcome(`The old text was not found in ${pathArg.value}.`);
    if (count > 1 && !allArg.value) {
      return errorOutcome(
        `The old text occurs ${count} times in ${pathArg.value}. Add more context or set replace_all.`,
      );
    }
    const updated = allArg.value
      ? original.split(oldArg.value).join(newArg.value)
      : original.replace(oldArg.value, () => newArg.value);
    await writeFile(resolved.value, updated, "utf8");
    const replaced = allArg.value ? count : 1;
    // Report the new text so the caller can show a review, never the whole file.
    const preview =
      newArg.value.length > 1500 ? `${newArg.value.slice(0, 1500)}\n[preview cut]` : newArg.value;
    return okOutcome(
      `Replaced ${replaced} occurrence(s) in ${pathArg.value}.\nNew text:\n${preview}`,
    );
  },
};

export const listDirectoryTool: KiaTool = {
  name: "list_directory",
  description: "List files and folders in a workspace directory.",
  action: "read",
  timeoutMs: 10_000,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: 'Directory relative to the workspace root (default ".").',
      },
    },
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const path = optionalString(input, "path");
    if (!path.ok) return Promise.resolve(err({ code: "invalid_path", message: path.error }));
    return pathPermission("list_directory", "read", workspace, path.value ?? ".");
  },
  async execute(input, context) {
    const pathArg = optionalString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const shown = pathArg.value ?? ".";
    const resolved = await resolveWorkspacePath(context.workspace, shown);
    if (!resolved.ok) return errorOutcome(resolved.error.message);
    const info = await stat(resolved.value).catch(() => undefined);
    if (!info) return errorOutcome(`Directory not found: ${shown}`);
    if (!info.isDirectory()) return errorOutcome(`Not a directory: ${shown}`);
    const entries = await readdir(resolved.value, { withFileTypes: true });
    entries.sort(
      (a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
    );
    const MAX = 500;
    const lines: string[] = [];
    for (const entry of entries.slice(0, MAX)) {
      if (entry.isDirectory()) {
        lines.push(`${entry.name}/`);
      } else {
        const size = await stat(resolve(resolved.value, entry.name))
          .then((s) => `${s.size} bytes`)
          .catch(() => "?");
        lines.push(`${entry.name} (${size})`);
      }
    }
    const more = entries.length > MAX ? `\n[${entries.length - MAX} more entries]` : "";
    return okOutcome(`Directory: ${shown}\n${lines.join("\n")}${more}`);
  },
};

export const searchFilesTool: KiaTool = {
  name: "search_files",
  description:
    'Find workspace files by glob pattern, for example "**/*.ts" or "src/**/*.test.ts". Skips node_modules and .git.',
  action: "read",
  timeoutMs: 15_000,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Glob pattern relative to the workspace root." },
      max_results: { type: "number", description: "Maximum results (default 100, max 500)." },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const pattern = requireString(input, "pattern");
    if (!pattern.ok) return Promise.resolve(err({ code: "invalid_path", message: pattern.error }));
    return Promise.resolve(ok({ tool: "search_files", action: "read", path: resolve(workspace) }));
  },
  async execute(input, context) {
    const patternArg = requireString(input, "pattern");
    if (!patternArg.ok) return errorOutcome(patternArg.error);
    const maxArg = optionalNumber(input, "max_results", { min: 1, max: 500 });
    if (!maxArg.ok) return errorOutcome(maxArg.error);
    const pattern = patternArg.value.replace(/^\.\//, "");
    let glob: Bun.Glob;
    try {
      glob = new Bun.Glob(pattern);
    } catch {
      return errorOutcome(`Invalid glob pattern: ${pattern}`);
    }
    const max = maxArg.value ?? 100;
    const matches: string[] = [];
    for await (const file of walkFiles(context.workspace, { maxFiles: 5000 })) {
      if (context.signal.aborted) return errorOutcome("Search was cancelled.");
      if (glob.match(file.rel)) {
        matches.push(file.rel);
        if (matches.length >= max) break;
      }
    }
    if (matches.length === 0) return okOutcome(`No files match: ${pattern}`);
    return okOutcome(`${matches.length} file(s) match ${pattern}:\n${matches.join("\n")}`);
  },
};

export const searchContentTool: KiaTool = {
  name: "search_content",
  description:
    "Search text inside workspace files. Literal match by default; set regex to true for a regular expression.",
  action: "read",
  timeoutMs: 20_000,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text or regular expression to find." },
      path: {
        type: "string",
        description: "Optional subdirectory to search (default workspace root).",
      },
      regex: {
        type: "boolean",
        description: "Treat the query as a regular expression (default false).",
      },
      max_results: { type: "number", description: "Maximum matching lines (default 50, max 200)." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  permission: (input, workspace) => {
    const query = requireString(input, "query");
    if (!query.ok) return Promise.resolve(err({ code: "invalid_path", message: query.error }));
    const path = optionalString(input, "path");
    if (!path.ok) return Promise.resolve(err({ code: "invalid_path", message: path.error }));
    return pathPermission("search_content", "read", workspace, path.value ?? ".");
  },
  async execute(input, context) {
    const queryArg = requireString(input, "query");
    if (!queryArg.ok) return errorOutcome(queryArg.error);
    if (queryArg.value.length === 0) return errorOutcome("The query is empty.");
    const pathArg = optionalString(input, "path");
    if (!pathArg.ok) return errorOutcome(pathArg.error);
    const regexArg = optionalBoolean(input, "regex");
    if (!regexArg.ok) return errorOutcome(regexArg.error);
    const maxArg = optionalNumber(input, "max_results", { min: 1, max: 200 });
    if (!maxArg.ok) return errorOutcome(maxArg.error);
    const rootResolved = await resolveWorkspacePath(context.workspace, pathArg.value ?? ".");
    if (!rootResolved.ok) return errorOutcome(rootResolved.error.message);
    let matcher: RegExp;
    try {
      const query = regexArg.value ? queryArg.value : escapeRegExp(queryArg.value);
      matcher = new RegExp(query);
    } catch {
      return errorOutcome("Invalid regular expression.");
    }
    const max = maxArg.value ?? 50;
    const results: string[] = [];
    const files = await collectFiles(rootResolved.value, 3000);
    await mapLimit(files, 8, async (file) => {
      if (results.length >= max || context.signal.aborted) return;
      if (isSecretPath(file.abs)) return;
      const info = await stat(file.abs).catch(() => undefined);
      if (!info || info.size > 512_000) return;
      const buf = await readFile(file.abs).catch(() => undefined);
      if (!buf || binaryCheck(buf)) return;
      const lines = buf.toString("utf8").split(/\r?\n/);
      lines.forEach((line, index) => {
        if (results.length >= max) return;
        if (line.length > 500) return;
        if (matcher.test(line)) {
          const display = line.length > 200 ? `${line.slice(0, 200)}...` : line;
          results.push(`${file.rel}:${index + 1}: ${display}`);
        }
      });
    });
    if (context.signal.aborted) return errorOutcome("Search was cancelled.");
    if (results.length === 0) return okOutcome(`No matches for: ${queryArg.value}`);
    results.sort();
    return okOutcome(`${results.length} match(es) for ${queryArg.value}:\n${results.join("\n")}`);
  },
};

async function collectFiles(
  root: string,
  max: number,
): Promise<Array<{ abs: string; rel: string }>> {
  const files: Array<{ abs: string; rel: string }> = [];
  const info = await stat(root).catch(() => undefined);
  if (!info) return files;
  if (info.isFile()) {
    const rel = relative(resolve(root, ".."), root).split(sep).join("/");
    return [{ abs: root, rel: rel.length > 0 ? rel : root }];
  }
  for await (const file of walkFiles(root, { maxFiles: max })) {
    files.push({ abs: file.abs, rel: file.rel });
  }
  return files;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  let index = text.indexOf(needle);
  while (index >= 0) {
    count++;
    index = text.indexOf(needle, index + needle.length);
  }
  return count;
}

/** Exposed for tests. */
export const fsToolInternals = { binaryCheck, countOccurrences, isRegularFile };
