# Test Report

Date: 2026-12-31. Environment: Linux (cloud VM), Bun 1.3.14, Node 24.

## Commands and results

| Check                      | Command             | Result                                                                                  |
| -------------------------- | ------------------- | --------------------------------------------------------------------------------------- |
| Typecheck                  | `bun run typecheck` | Passed                                                                                  |
| Lint and format            | `bun run lint`      | Passed (84 files)                                                                       |
| Unit and integration tests | `bun test`          | 113 passed, 0 failed, 7 files                                                           |
| Build                      | `bun run build`     | Passed: 7 packages (shared, providers, agent-runtime, permissions, tools, storage, cli) |

Test files:

| File                                            | Tests |
| ----------------------------------------------- | ----- |
| `packages/shared/test/paths.test.ts`            | 9     |
| `packages/providers/test/providers.test.ts`     | 14    |
| `packages/agent-runtime/test/runtime.test.ts`   | 20    |
| `packages/permissions/test/permissions.test.ts` | 18    |
| `packages/tools/test/tools.test.ts`             | 32    |
| `packages/storage/test/storage.test.ts`         | 19    |
| `apps/cli/test/runner.test.ts`                  | 10    |

## Manual CLI checks (temp `KIA_HOME`)

| Command                   | Result                                                              |
| ------------------------- | ------------------------------------------------------------------- |
| `kia version`, `kia help` | Printed version and usage                                           |
| `kia doctor`              | Database ok, workspace ok, model server fail (Ollama not installed) |
| `kia sessions`            | "No saved sessions."                                                |
| `kia backup`              | Wrote a backup file under `$KIA_HOME/backups`                       |
| `kia restore <junk file>` | Rejected, exit 1, database unchanged                                |
| `kia restore` (no file)   | Usage text, exit 2                                                  |

## Not tested (blocked or out of scope)

| Area                                          | Status     | Reason                                        |
| --------------------------------------------- | ---------- | --------------------------------------------- |
| Real Ollama inference (`kia chat`, `kia ask`) | Not tested | Ollama is not installed in this environment   |
| macOS behavior (paths, shell)                 | Not tested | Linux VM only                                 |
| Tauri desktop build                           | Blocked    | Rust not installed and no desktop app exists  |
| Brand Book visual match                       | Blocked    | Brand Book and logo assets were not delivered |
| GitHub Actions CI                             | Not tested | No remote to push to in this sandbox          |
| Semantic memory, Model Manager                | Not tested | Not implemented yet                           |
