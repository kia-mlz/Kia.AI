import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { SettingsStore } from "@kia/storage";
import { discoverSkills, type Skill } from "./skills.ts";

export const HOOK_EVENTS = ["pre_tool_use"] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface HookDefinition {
  event: HookEvent;
  /** Command to run. Passed to the process directly, never through a shell. */
  command: string;
  args: string[];
  timeoutMs: number;
  /** Plugin that provided the hook, or "config" for a standalone hook file. */
  source: string;
}

export interface McpServerConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** Plugin that provided the server. */
  source: string;
}

/** A plugin folder with `plugin.json` and optional `skills/*.md`. */
export interface PluginManifest {
  name: string;
  version: string;
  description: string;
  dir: string;
  skills: Skill[];
  mcpServers: Record<string, McpServerConfig>;
  hooks: HookDefinition[];
}

export interface PluginParseError {
  dir: string;
  message: string;
}

const PLUGIN_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SETTING_KEY = "plugins.enabled";

export function getEnabledPlugins(settings: SettingsStore): string[] {
  const raw = settings.getJson<unknown>(SETTING_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

export function setPluginEnabled(settings: SettingsStore, name: string, enabled: boolean): void {
  const current = new Set(getEnabledPlugins(settings));
  if (enabled) current.add(name);
  else current.delete(name);
  settings.setJson(SETTING_KEY, [...current].sort());
}

export function isPluginEnabled(settings: SettingsStore, name: string): boolean {
  return getEnabledPlugins(settings).includes(name);
}

/**
 * Validate `plugin.json` content. Returns the parsed parts or a clear error.
 * Nothing in the manifest runs code by itself.
 */
export function parsePluginManifest(
  raw: unknown,
  dir: string,
  sourceName?: string,
): { ok: true; value: Omit<PluginManifest, "skills"> } | { ok: false; message: string } {
  return validateManifest(raw, dir, sourceName);
}

function validateManifest(
  raw: unknown,
  dir: string,
  sourceName?: string,
): { ok: true; value: Omit<PluginManifest, "skills"> } | { ok: false; message: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "plugin.json must be a JSON object." };
  }
  const record = raw as Record<string, unknown>;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (!PLUGIN_NAME.test(name)) {
    return {
      ok: false,
      message:
        'plugin.json needs a "name" like my-plugin (lowercase letters, numbers, dot, dash, underscore).',
    };
  }
  const source = sourceName ?? name;
  const version = typeof record.version === "string" ? record.version.trim() : "";
  const description = typeof record.description === "string" ? record.description.trim() : "";

  const mcpServers: Record<string, McpServerConfig> = {};
  if (record.mcp !== undefined) {
    if (record.mcp === null || typeof record.mcp !== "object" || Array.isArray(record.mcp)) {
      return { ok: false, message: '"mcp" must be an object of server name to server config.' };
    }
    for (const [serverName, value] of Object.entries(record.mcp as Record<string, unknown>)) {
      if (!PLUGIN_NAME.test(serverName)) {
        return { ok: false, message: `Invalid MCP server name: ${serverName}` };
      }
      const server = parseMcpServer(value, serverName, source);
      if (!server.ok) return server;
      mcpServers[serverName] = server.value;
    }
  }

  const hooks: HookDefinition[] = [];
  if (record.hooks !== undefined) {
    if (!Array.isArray(record.hooks)) {
      return { ok: false, message: '"hooks" must be a list.' };
    }
    for (const [index, item] of record.hooks.entries()) {
      const hook = parseHook(item, source, index);
      if (!hook.ok) return hook;
      hooks.push(hook.value);
    }
  }

  return { ok: true, value: { name, version, description, dir, mcpServers, hooks } };
}

export function parseMcpServer(
  raw: unknown,
  serverName: string,
  source: string,
): { ok: true; value: McpServerConfig } | { ok: false; message: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: `MCP server "${serverName}" must be an object.` };
  }
  const record = raw as Record<string, unknown>;
  const command = typeof record.command === "string" ? record.command.trim() : "";
  if (command.length === 0) {
    return { ok: false, message: `MCP server "${serverName}" needs a command.` };
  }
  const args: string[] = [];
  if (record.args !== undefined) {
    if (!Array.isArray(record.args) || record.args.some((a) => typeof a !== "string")) {
      return { ok: false, message: `MCP server "${serverName}": args must be a list of strings.` };
    }
    args.push(...(record.args as string[]));
  }
  const env: Record<string, string> = {};
  if (record.env !== undefined) {
    if (
      record.env === null ||
      typeof record.env !== "object" ||
      Array.isArray(record.env) ||
      Object.values(record.env as Record<string, unknown>).some((v) => typeof v !== "string")
    ) {
      return { ok: false, message: `MCP server "${serverName}": env must map names to strings.` };
    }
    for (const [key, value] of Object.entries(record.env as Record<string, string>)) {
      env[key] = value;
    }
  }
  return { ok: true, value: { command, args, env, source } };
}

export function parseHook(
  raw: unknown,
  source: string,
  index: number,
): { ok: true; value: HookDefinition } | { ok: false; message: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: `Hook ${index + 1} must be an object.` };
  }
  const record = raw as Record<string, unknown>;
  const event = typeof record.event === "string" ? record.event : "";
  if (!HOOK_EVENTS.includes(event as HookEvent)) {
    return {
      ok: false,
      message: `Hook ${index + 1}: event must be one of: ${HOOK_EVENTS.join(", ")}.`,
    };
  }
  const command = typeof record.command === "string" ? record.command.trim() : "";
  if (command.length === 0) {
    return { ok: false, message: `Hook ${index + 1} needs a command.` };
  }
  const args: string[] = [];
  if (record.args !== undefined) {
    if (!Array.isArray(record.args) || record.args.some((a) => typeof a !== "string")) {
      return { ok: false, message: `Hook ${index + 1}: args must be a list of strings.` };
    }
    args.push(...(record.args as string[]));
  }
  let timeoutMs = 5000;
  if (record.timeoutMs !== undefined) {
    if (
      typeof record.timeoutMs !== "number" ||
      !Number.isFinite(record.timeoutMs) ||
      record.timeoutMs < 100 ||
      record.timeoutMs > 60_000
    ) {
      return { ok: false, message: `Hook ${index + 1}: timeoutMs must be between 100 and 60000.` };
    }
    timeoutMs = Math.floor(record.timeoutMs);
  }
  return { ok: true, value: { event: event as HookEvent, command, args, timeoutMs, source } };
}

/**
 * Find plugins in `dirs`. Each plugin is one subfolder with `plugin.json`.
 * A broken manifest is reported in `errors` and skipped; it never stops the
 * others.
 */
export async function discoverPlugins(
  dirs: readonly string[],
): Promise<{ plugins: PluginManifest[]; errors: PluginParseError[] }> {
  const plugins: PluginManifest[] = [];
  const errors: PluginParseError[] = [];
  const seen = new Set<string>();
  for (const root of dirs) {
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      continue;
    }
    entries.sort();
    for (const entry of entries) {
      const dir = resolve(join(root, entry));
      let raw: unknown;
      try {
        raw = JSON.parse(await readFile(join(dir, "plugin.json"), "utf8"));
      } catch (cause) {
        // No plugin.json in this folder: not a plugin. Skip quietly.
        if ((cause as NodeJS.ErrnoException)?.code === "ENOENT") continue;
        errors.push({ dir, message: "plugin.json is not valid JSON." });
        continue;
      }
      const parsed = validateManifest(raw, dir);
      if (!parsed.ok) {
        errors.push({ dir, message: parsed.message });
        continue;
      }
      if (seen.has(parsed.value.name)) {
        errors.push({ dir, message: `Duplicate plugin name "${parsed.value.name}"; skipped.` });
        continue;
      }
      seen.add(parsed.value.name);
      const skills = await discoverSkills([join(dir, "skills")]);
      for (const problem of skills.errors) errors.push({ dir, message: problem });
      plugins.push({ ...parsed.value, skills: skills.skills });
    }
  }
  return { plugins, errors };
}
