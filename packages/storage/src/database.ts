import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { databasePath } from "@kia/shared";
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from "./migrations.ts";

export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MigrationError";
  }
}

export interface OpenDatabaseOptions {
  /** Database file. Defaults to `databasePath()` (`~/.kia/kia.sqlite` or `$KIA_HOME`). */
  path?: string;
  /** Migrations to apply. Defaults to the built-in list. Tests inject custom ones. */
  migrations?: readonly Migration[];
}

export interface MigrationResult {
  applied: number[];
  version: number;
}

/**
 * One SQLite connection with Kia.AI pragmas and a versioned migration runner.
 * Use `:memory:` for a throwaway database in tests.
 */
export class KiaDatabase {
  readonly path: string;
  readonly db: Database;
  private readonly migrations: readonly Migration[];

  private constructor(path: string, db: Database, migrations: readonly Migration[]) {
    this.path = path;
    this.db = db;
    this.migrations = migrations;
  }

  static open(options: OpenDatabaseOptions = {}): KiaDatabase {
    const path = options.path ?? databasePath();
    const migrations = options.migrations ?? MIGRATIONS;
    if (path !== ":memory:") {
      mkdirSync(dirname(resolve(path)), { recursive: true });
    }
    const db = new Database(path, { create: true });
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec("PRAGMA busy_timeout = 5000;");
    if (path !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
    }
    return new KiaDatabase(path, db, migrations);
  }

  /** Current schema version recorded in the database. */
  get schemaVersion(): number {
    this.ensureVersionTable();
    const row = this.db
      .query<{ version: number | null }, []>("SELECT MAX(version) AS version FROM schema_versions")
      .get();
    return row?.version ?? 0;
  }

  /**
   * Apply all pending migrations in version order. Each migration runs in its
   * own transaction: a failure rolls that migration back completely.
   * Refuses a database that is newer than this code.
   */
  migrate(): MigrationResult {
    this.ensureVersionTable();
    const latest = this.migrations.reduce((max, m) => Math.max(max, m.version), 0);
    const current = this.schemaVersion;
    if (current > latest) {
      throw new MigrationError(
        `The database schema (version ${current}) is newer than this application (version ${latest}). Update Kia.AI.`,
      );
    }
    const pending = [...this.migrations]
      .filter((m) => m.version > current)
      .sort((a, b) => a.version - b.version);
    const applied: number[] = [];
    for (const migration of pending) {
      const run = this.db.transaction(() => {
        this.db.exec(migration.sql);
        this.db
          .query("INSERT INTO schema_versions (version, name, applied_at) VALUES (?, ?, ?)")
          .run(migration.version, migration.name, nowIso());
      });
      try {
        run();
      } catch (cause) {
        throw new MigrationError(
          `Migration ${migration.version} (${migration.name}) failed and was rolled back: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          { cause },
        );
      }
      applied.push(migration.version);
    }
    return { applied, version: this.schemaVersion };
  }

  /** Returns the SQLite integrity check result. "ok" means healthy. */
  integrityCheck(): string {
    const rows = this.db.query<{ integrity_check?: string }, []>("PRAGMA integrity_check").all();
    const values = rows
      .map((row) => Object.values(row)[0])
      .filter((v): v is string => typeof v === "string");
    return values.join("; ") || "ok";
  }

  /** Run `fn` inside a transaction. Rolls back when `fn` throws. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  close(): void {
    this.db.close();
  }

  private ensureVersionTable(): void {
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);",
    );
  }
}

/**
 * Create a consistent copy of the database at `targetPath` using VACUUM INTO.
 * The copy includes committed WAL content. `targetPath` must not exist.
 */
export function backupDatabase(db: KiaDatabase, targetPath: string): string {
  const target = resolve(targetPath);
  mkdirSync(dirname(target), { recursive: true });
  db.db.query("VACUUM INTO ?").run(target);
  return target;
}

/** Build a timestamped backup file path inside `directory`. */
export function backupFilePath(directory: string, now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  return join(resolve(directory), `kia-backup-${stamp}.sqlite`);
}

export class RestoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RestoreError";
  }
}

export interface RestoreResult {
  databasePath: string;
  restoredFrom: string;
  /** Copy of the database that was replaced, when one existed. */
  previousDatabaseBackup?: string;
  schemaVersion: number;
}

/**
 * Replace `dbPath` with `backupPath`. The caller must close any open
 * connection to `dbPath` first.
 *
 * Safety: the backup is checked before anything is changed. A corrupt or
 * newer backup is rejected and the current database stays untouched. The
 * current database is copied to `<dbPath>.pre-restore-<stamp>` before the
 * replace, so a bad restore can be undone.
 */
export function restoreDatabase(dbPath: string, backupPath: string): RestoreResult {
  const target = resolve(dbPath);
  const source = resolve(backupPath);
  if (target === source)
    throw new RestoreError("The backup path is the same as the database path.");
  let backupInfo: ReturnType<typeof statSync>;
  try {
    backupInfo = statSync(source);
  } catch {
    throw new RestoreError(`Backup file not found: ${source}`);
  }
  if (!backupInfo.isFile()) throw new RestoreError(`Backup path is not a file: ${source}`);

  let schemaVersion: number;
  try {
    const probe = new Database(source, { readonly: true });
    try {
      const integrity = probe
        .query<{ integrity_check?: string }, []>("PRAGMA integrity_check")
        .all();
      const first = integrity[0] ? Object.values(integrity[0])[0] : undefined;
      if (first !== "ok") {
        throw new RestoreError(`Backup failed the integrity check: ${String(first ?? "unknown")}`);
      }
      const versionRow = probe
        .query<{ version: number | null }, []>(
          "SELECT MAX(version) AS version FROM schema_versions",
        )
        .get();
      schemaVersion = versionRow?.version ?? 0;
    } finally {
      probe.close();
    }
  } catch (cause) {
    if (cause instanceof RestoreError) throw cause;
    throw new RestoreError(
      `The backup cannot be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
  if (schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new RestoreError(
      `The backup schema (version ${schemaVersion}) is newer than this application (version ${LATEST_SCHEMA_VERSION}).`,
    );
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let previousDatabaseBackup: string | undefined;
  let hadExisting = false;
  try {
    const existing = statSync(target);
    if (existing.isFile()) {
      const candidate = `${target}.pre-restore-${stamp}`;
      const current = KiaDatabase.open({ path: target });
      try {
        backupDatabase(current, candidate);
      } finally {
        current.close();
      }
      previousDatabaseBackup = candidate;
      hadExisting = true;
    }
  } catch {
    // No current database, or it cannot be copied. Nothing to keep.
    hadExisting = false;
  }

  // Copy the backup next to the target, then rename for an atomic replace.
  const temp = `${target}.restore-${stamp}.tmp`;
  copyFileSync(source, temp);
  renameSync(temp, target);
  for (const suffix of ["-wal", "-shm"]) {
    try {
      rmSync(`${target}${suffix}`, { force: true });
    } catch {
      // Ignore a missing sidecar file.
    }
  }
  return {
    databasePath: target,
    restoredFrom: source,
    ...(hadExisting && previousDatabaseBackup ? { previousDatabaseBackup } : {}),
    schemaVersion,
  };
}

function nowIso(): string {
  return new Date().toISOString();
}
