import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Name of the per-user configuration directory. */
export const KIA_HOME_DIR = ".kia";

/** Environment variable that overrides the Kia home directory. Used by tests. */
export const KIA_HOME_ENV = "KIA_HOME";

/**
 * Return the Kia home directory (`~/.kia` by default, or `$KIA_HOME`).
 * The path is not created. Callers create it when they write to it.
 */
export function kiaHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[KIA_HOME_ENV];
  if (override && override.trim().length > 0) {
    return resolve(override);
  }
  return join(homedir(), KIA_HOME_DIR);
}

/** Path to the global configuration file. */
export function configPath(home: string = kiaHome()): string {
  return join(home, "config.toml");
}

/** Path to the SQLite database file. */
export function databasePath(home: string = kiaHome()): string {
  return join(home, "kia.sqlite");
}

/** Path to the default artifact directory for generated media. */
export function artifactsDir(home: string = kiaHome()): string {
  return join(home, "artifacts");
}

/** Name of the project memory file placed at a project root. */
export const PROJECT_MEMORY_FILE = "KIA.md";

/** Resolve the project memory file for a workspace directory. */
export function projectMemoryPath(workspace: string): string {
  return join(resolve(workspace), PROJECT_MEMORY_FILE);
}
