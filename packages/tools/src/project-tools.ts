import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { ok } from "@kia/shared";
import { errorOutcome, type KiaTool, okOutcome } from "./types.ts";
import { isRegularFile, walkFiles } from "./walk.ts";

export const inspectProjectTool: KiaTool = {
  name: "inspect_project",
  description:
    "Summarize the workspace: package scripts, top-level files, file counts by extension, and whether git is present.",
  action: "read",
  timeoutMs: 15_000,
  parameters: { type: "object", properties: {}, additionalProperties: false },
  permission: (_input, workspace) =>
    Promise.resolve(ok({ tool: "inspect_project", action: "read", path: resolve(workspace) })),
  async execute(_input, context) {
    const root = context.workspace;
    const lines: string[] = [];
    lines.push(`Workspace: ${root}`);

    const pkgPath = join(root, "package.json");
    if (await isRegularFile(pkgPath)) {
      try {
        const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
          name?: unknown;
          scripts?: Record<string, unknown>;
        };
        lines.push(`Package: ${typeof pkg.name === "string" ? pkg.name : "(unnamed)"}`);
        const scripts = pkg.scripts ?? {};
        const names = Object.keys(scripts);
        if (names.length > 0) {
          lines.push("Scripts:");
          for (const name of names.slice(0, 30)) lines.push(`  - ${name}`);
        }
      } catch {
        lines.push("Package: package.json is not valid JSON.");
      }
    }

    const hasGit = await stat(join(root, ".git"))
      .then(() => true)
      .catch(() => false);
    lines.push(`Git repository: ${hasGit ? "yes" : "no"}`);

    let top: string[] = [];
    try {
      const entries = await readdir(root, { withFileTypes: true });
      top = entries
        .filter((entry) => !entry.name.startsWith(".") && entry.name !== "node_modules")
        .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
        .sort()
        .slice(0, 50);
    } catch {
      // Unreadable workspace.
    }
    if (top.length > 0) lines.push(`Top level: ${top.join(", ")}`);

    const counts = new Map<string, number>();
    let total = 0;
    for await (const file of walkFiles(root, { maxFiles: 3000 })) {
      if (context.signal.aborted) return errorOutcome("Inspection was cancelled.");
      const ext = extname(file.rel).toLowerCase() || "(no extension)";
      counts.set(ext, (counts.get(ext) ?? 0) + 1);
      total++;
    }
    const topExt = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([ext, count]) => `${ext}: ${count}`);
    lines.push(`Files scanned: ${total}`);
    if (topExt.length > 0) lines.push(`By extension: ${topExt.join(", ")}`);
    return okOutcome(lines.join("\n"));
  },
};
