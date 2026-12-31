# @kia/storage

SQLite persistence for Kia.AI, on Bun's built-in `bun:sqlite`. No native
module to compile and no runtime dependency.

## Open and migrate

```ts
import { KiaDatabase, SettingsStore, SessionStore } from "@kia/storage";

const database = KiaDatabase.open(); // ~/.kia/kia.sqlite, or $KIA_HOME
database.migrate(); // applies pending migrations, each in one transaction
const settings = new SettingsStore(database);
const sessions = new SessionStore(database);
database.close();
```

`KiaDatabase.open({ path: ":memory:" })` gives a throwaway database for tests.

Migrations are numbered and recorded in `schema_versions`. Applied migrations
are never edited; add a new one. A failed migration rolls back completely. A
database with a newer schema than the code is refused, not downgraded.

## Stores

| Class             | Purpose                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `SettingsStore`   | Key-value settings, plus JSON helpers                                                                      |
| `ProjectStore`    | Projects with a unique path                                                                                |
| `SessionStore`    | Sessions, messages (`seq` ordering, paging, history, trim)                                                 |
| `MemoryStore`     | Memory records: category, source history, version, confidence, expiry, keyword search, duplicate detection |
| `SqliteAuditLog`  | `AuditSink` for the permission engine; `list()` newest first                                               |
| `ToolCallStore`   | Execution history of tool calls                                                                            |
| `CheckpointStore` | Saved agent state per session                                                                              |

## Backup and restore

```ts
import { backupDatabase, backupFilePath, restoreDatabase } from "@kia/storage";

const file = backupFilePath("/path/to/backups");
backupDatabase(database, file); // consistent copy using VACUUM INTO

// restore: close the open connection first
database.close();
const result = restoreDatabase("/path/to/kia.sqlite", file);
```

`restoreDatabase` checks the backup with `PRAGMA integrity_check` and the
schema version **before** it changes anything. A corrupt or newer backup is
rejected and the current database stays as it was. The replaced database is
copied to `<db>.pre-restore-<stamp>` first, and the replace is atomic.

## Rules

- Foreign keys are enabled. Deleting a session deletes its messages and
  checkpoints. Deleting a project keeps its sessions and sets `project_id` to
  null, so no conversation is lost.
- Large media files are not stored in SQLite. Only paths and metadata go in.
- Storage lives behind these classes. Other packages do not touch SQLite.

## Test

```bash
bun test packages/storage
```
