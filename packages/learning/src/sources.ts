import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve, sep } from "node:path";
import type { KnowledgeSourceRecord } from "@kia/storage";
import { htmlToText, looksLikeText, normalizeText } from "./text.ts";

export interface KnowledgeDocument {
  /** Path or URL inside the source. Empty for notes. */
  path: string;
  text: string;
}

export interface CollectOptions {
  /** Injectable fetch (tests). */
  fetch?: typeof fetch;
  /** GitHub token for a higher API rate limit (optional). */
  githubToken?: string;
  signal?: AbortSignal;
  /** Maximum documents per source. Defaults to 200 for projects, 60 for GitHub. */
  maxFiles?: number;
  /** Maximum bytes per document. Defaults to 200000. */
  maxBytes?: number;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  "target",
]);

const TEXT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".rst",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".json",
  ".yml",
  ".yaml",
  ".toml",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".xml",
  ".csv",
  ".env.example",
]);

const SKIP_FILES = new Set([
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "pnpm-lock.yaml",
  "Cargo.lock",
  "poetry.lock",
]);

/**
 * Collect text documents from a knowledge source. Network sources (web and
 * GitHub) use the fetch function, so tests can inject a fake one.
 */
export async function collectDocuments(
  source: Pick<KnowledgeSourceRecord, "kind" | "target">,
  options: CollectOptions = {},
): Promise<KnowledgeDocument[]> {
  if (source.kind === "project") return collectProject(source.target, options);
  if (source.kind === "web") return collectWeb(source.target, options);
  if (source.kind === "github") return collectGithub(source.target, options);
  return collectNote(source.target);
}

/** Read text files from a local project folder, with size and count limits. */
export function collectProject(target: string, options: CollectOptions = {}): KnowledgeDocument[] {
  const root = resolve(target);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Project folder not found: ${root}`);
  }
  const maxFiles = options.maxFiles ?? 200;
  const maxBytes = options.maxBytes ?? 200_000;
  const docs: KnowledgeDocument[] = [];
  const walk = (dir: string): void => {
    if (docs.length >= maxFiles) return;
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as typeof entries;
    } catch {
      return;
    }
    for (const entry of entries) {
      if (docs.length >= maxFiles) return;
      const name = entry.name;
      if (name.startsWith(".")) continue;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SKIP_FILES.has(name)) continue;
      if (name.endsWith(".min.js") || name.endsWith(".map")) continue;
      const ext = extname(name).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext)) continue;
      let buffer: Uint8Array;
      try {
        const stat = statSync(full);
        if (stat.size === 0 || stat.size > maxBytes) continue;
        buffer = readFileSync(full);
      } catch {
        continue;
      }
      if (!looksLikeText(buffer)) continue;
      const text = normalizeText(new TextDecoder().decode(buffer));
      if (text.length === 0) continue;
      docs.push({ path: relative(root, full).split(sep).join("/"), text });
    }
  };
  walk(root);
  return docs;
}

async function collectWeb(
  target: string,
  options: CollectOptions = {},
): Promise<KnowledgeDocument[]> {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Error(`Invalid web address: ${target}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https web addresses are supported.");
  }
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const signal = combine(options.signal, 30_000);
  const response = await fetchImpl(url.toString(), {
    headers: { "user-agent": "Kia.AI learning bot" },
    redirect: "follow",
    signal,
  });
  if (!response.ok) throw new Error(`The web page returned status ${response.status}.`);
  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (type.length > 0 && !/text\/|json|xml|markdown/.test(type)) {
    throw new Error(`The web page is not text (${type}).`);
  }
  const raw = (await response.text()).slice(0, options.maxBytes ?? 500_000);
  const text =
    /html/.test(type) || /<html|<body|<p\b/i.test(raw) ? htmlToText(raw) : normalizeText(raw);
  if (text.length === 0) return [];
  return [{ path: url.toString(), text }];
}

export function parseGithubTarget(target: string): { owner: string; repo: string } {
  const trimmed = target
    .trim()
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/\.git$/i, "");
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/.exec(trimmed);
  if (!match?.[1] || !match?.[2]) {
    throw new Error("GitHub source must look like owner/repo or https://github.com/owner/repo.");
  }
  return { owner: match[1], repo: match[2] };
}

interface GithubTreeEntry {
  path?: unknown;
  type?: unknown;
  size?: unknown;
}

async function collectGithub(
  target: string,
  options: CollectOptions = {},
): Promise<KnowledgeDocument[]> {
  const { owner, repo } = parseGithubTarget(target);
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "Kia.AI learning bot",
  };
  if (options.githubToken) headers.authorization = `Bearer ${options.githubToken}`;
  const api = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const info = await fetchImpl(api, { headers, signal: combine(options.signal, 30_000) });
  if (!info.ok) {
    throw new Error(
      info.status === 404
        ? `GitHub repository not found: ${owner}/${repo}`
        : `GitHub returned status ${info.status} for ${owner}/${repo}.`,
    );
  }
  const meta = (await info.json()) as { default_branch?: unknown };
  const branch = typeof meta.default_branch === "string" ? meta.default_branch : "main";
  const treeResponse = await fetchImpl(
    `${api}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers, signal: combine(options.signal, 30_000) },
  );
  if (!treeResponse.ok) {
    throw new Error(`GitHub returned status ${treeResponse.status} for the file tree.`);
  }
  const treeBody = (await treeResponse.json()) as { tree?: unknown };
  const entries = Array.isArray(treeBody.tree) ? (treeBody.tree as GithubTreeEntry[]) : [];
  const maxFiles = options.maxFiles ?? 60;
  const maxBytes = options.maxBytes ?? 200_000;
  const picked: string[] = [];
  for (const entry of entries) {
    if (picked.length >= maxFiles) break;
    if (entry.type !== "blob" || typeof entry.path !== "string") continue;
    const path = entry.path;
    if (path.split("/").some((part) => SKIP_DIRS.has(part) || part.startsWith("."))) continue;
    const name = path.split("/").at(-1) ?? "";
    if (SKIP_FILES.has(name) || name.endsWith(".min.js") || name.endsWith(".map")) continue;
    if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase())) continue;
    if (typeof entry.size === "number" && (entry.size === 0 || entry.size > maxBytes)) continue;
    picked.push(path);
  }
  const docs: KnowledgeDocument[] = [];
  for (const path of picked) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(branch)}/${encoded}`;
    const response = await fetchImpl(rawUrl, { signal: combine(options.signal, 30_000) });
    if (!response.ok) continue;
    const text = normalizeText((await response.text()).slice(0, maxBytes));
    if (text.length > 0) docs.push({ path, text });
  }
  return docs;
}

function collectNote(target: string): KnowledgeDocument[] {
  const text = normalizeText(target);
  if (text.length === 0) return [];
  return [{ path: "note", text }];
}

function combine(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
