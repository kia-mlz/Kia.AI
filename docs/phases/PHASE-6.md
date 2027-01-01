# Phase 6 — Persistence, Memory, and CLI

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## Objectives

SQLite persistence with versioned migrations, conversation and project
storage, persistent memory, audit and tool-call history, backup and restore,
and a first working command line interface that connects all packages.

## Implemented

### `@kia/storage` (on `bun:sqlite`, no runtime dependency)

- `KiaDatabase`: opens `~/.kia/kia.sqlite` (or `$KIA_HOME`), sets WAL, foreign
  keys, busy timeout. `migrate()` applies pending migrations, one transaction
  each. A failed migration rolls back. A database newer than the code is
  refused.
- Schema v1 tables: `schema_versions`, `settings`, `projects`, `sessions`,
  `messages`, `memories`, `memory_sources`, `tool_calls`, `audit_logs`,
  `checkpoints`, `app_events`. Indexes on session order, project, and time.
- `SettingsStore`, `ProjectStore`, `SessionStore` (ordered `seq`, paging,
  `history()` for the provider, `trimMessages`), `MemoryStore`,
  `SqliteAuditLog` (implements `AuditSink`), `ToolCallStore`,
  `CheckpointStore`, `AppEventStore`.
- `MemoryStore`: category, source history (`memory_sources`), version,
  confidence, relevance, sensitivity, expiry, project isolation, duplicate
  detection (normalized content in the same category and project), keyword
  search ranked exact → prefix → substring.
- `backupDatabase` (VACUUM INTO, includes WAL content), `backupFilePath`,
  `restoreDatabase` (integrity check and schema check first, atomic replace,
  keeps `<db>.pre-restore-<stamp>`).
- Foreign keys: deleting a session deletes its messages and checkpoints;
  deleting a project keeps its sessions and sets `project_id` to null.

### `@kia/cli` (`apps/cli`)

- `kia chat` — interactive chat with streaming text, tool activity, permission
  prompts, `/mode`, `/model`, `/new`, `/exit`.
- `kia ask <text...>` — one-shot task.
- `kia models`, `kia sessions`, `kia backup`, `kia restore <file>`, `kia doctor`,
  `kia help`, `kia version`.
- `ChatRunner` connects `OllamaProvider` (or any provider), `AgentRuntime`,
  `ToolRegistry`, and SQLite: saves user and assistant messages, tool calls and
  results, audit rows, tool-call history, and app events; continues sessions
  with earlier history.
- Defaults: model from setting `model`, `KIA_MODEL`, else `llama3.2:3b`; mode
  `ask`; server from `OLLAMA_HOST` or `http://127.0.0.1:11434`.
- No interactive terminal (piped input) means tool approval is denied, not
  silently allowed.

## Tests

- `bun test packages/storage`: 19 tests passed (fresh migrate, idempotent
  migrate, failed migration rollback, newer schema refused, WAL two
  connections, settings, projects, sessions and messages, cascade, trim,
  500-message paging, memory duplicate, versions, sources, search, expiry,
  project isolation, audit log, tool calls, checkpoints, backup and restore
  roundtrip, corrupt backup rejection, WAL backup).
- `bun test apps/cli`: 10 tests passed (argument parsing, answer and save,
  tool call with permission, denied call, session continue with history, mode
  and model switch, unknown session, failure without assistant message).
- Manual CLI runs with `KIA_HOME` in a temp folder: `version`, `help`,
  `doctor` (database ok, workspace ok, model server fail because Ollama is not
  installed), `sessions`, `backup`, `restore` with a bad file (rejected, exit
  1), `restore` without a file (usage, exit 2).
- Not tested: `kia chat` and `kia ask` against a real model. Ollama is not
  installed in this environment. The same code path is covered by runner tests
  with `FakeProvider`.

## Known limitations

- Keyword memory search only. Embeddings and semantic recall are not
  implemented. No automatic memory extraction from conversations yet.
- Checkpoints are saved for recovery of run metadata; the agent does not
  resume a half-finished task after a crash yet.
- `run_command` and file tools are not OS-sandboxed (same as Phase 4).
- No Model Manager (pull with progress, compatibility check, removal).
- Desktop app and KiaDot design tokens are not started: the Brand Book assets
  are not available and Rust is not installed.
