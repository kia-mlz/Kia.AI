import { join } from "node:path";
import type { SettingsStore } from "@kia/storage";
import {
  discoverPlugins,
  getEnabledPlugins,
  type HookDefinition,
  type McpServerConfig,
  type PluginManifest,
} from "./plugins.ts";
import { discoverSkills, type Skill } from "./skills.ts";

export interface LoadedExtensions {
  /** Every valid plugin found, enabled or not. */
  plugins: PluginManifest[];
  /** Names of plugins the user enabled. */
  enabledNames: string[];
  /** Skills from the user, the workspace, and enabled plugins. */
  skills: Skill[];
  /** MCP servers from enabled plugins. */
  mcpServers: Record<string, McpServerConfig>;
  /** Hooks from enabled plugins. */
  hooks: HookDefinition[];
  errors: string[];
}

/**
 * Discover plugins and skills from two places:
 * - user folders: `$KIA_HOME/plugins/*` and `$KIA_HOME/skills/*`
 * - workspace folders: `<workspace>/.kia/plugins/*` and `<workspace>/.kia/skills/*`
 *
 * Only enabled plugins add skills, MCP servers, and hooks. Disabled plugins
 * are listed but contribute nothing. User and workspace skills are always
 * available; they are plain text instructions, not code.
 */
export async function loadExtensions(options: {
  home: string;
  workspace: string;
  settings: SettingsStore;
}): Promise<LoadedExtensions> {
  const errors: string[] = [];
  const pluginDirs = [join(options.home, "plugins"), join(options.workspace, ".kia", "plugins")];
  const found = await discoverPlugins(pluginDirs);
  for (const problem of found.errors) errors.push(`${problem.dir}: ${problem.message}`);

  const enabledNames = getEnabledPlugins(options.settings);
  const enabledSet = new Set(enabledNames);
  const enabled = found.plugins.filter((plugin) => enabledSet.has(plugin.name));

  const skills: Skill[] = [];
  const seenSkills = new Set<string>();
  const addSkills = (list: readonly Skill[]): void => {
    for (const skill of list) {
      if (seenSkills.has(skill.name)) continue;
      seenSkills.add(skill.name);
      skills.push(skill);
    }
  };
  const plain = await discoverSkills([
    join(options.home, "skills"),
    join(options.workspace, ".kia", "skills"),
  ]);
  for (const problem of plain.errors) errors.push(problem);
  addSkills(plain.skills);
  for (const plugin of enabled) addSkills(plugin.skills);

  const mcpServers: Record<string, McpServerConfig> = {};
  for (const plugin of enabled) {
    for (const [name, config] of Object.entries(plugin.mcpServers)) {
      if (mcpServers[name]) {
        errors.push(
          `MCP server "${name}" from plugin "${plugin.name}" was skipped: it is already defined by plugin "${mcpServers[name]?.source}".`,
        );
        continue;
      }
      mcpServers[name] = config;
    }
  }

  const hooks: HookDefinition[] = [];
  for (const plugin of enabled) hooks.push(...plugin.hooks);

  return { plugins: found.plugins, enabledNames, skills, mcpServers, hooks, errors };
}
