# Test Report

Date: 2027-01-01. Environment: macOS (Apple Silicon), Bun 1.5.0. Earlier
Phases 2–6 were verified on Linux (cloud VM), Bun 1.3.14.

## Commands and results (memory extraction)

| Check                      | Command             | Result                                                                                                           |
| -------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Typecheck                  | `bun run typecheck` | Passed                                                                                                           |
| Lint and format            | `bun run lint`      | Passed                                                                                                           |
| Unit and integration tests | `bun test`          | 174 passed, 0 failed, 11 files                                                                                   |
| Build                      | `bun run build`     | Passed: 10 packages (shared, providers, agent-runtime, permissions, tools, storage, models, coding, memory, cli) |

Test files:

| File                                            | Tests |
| ----------------------------------------------- | ----- |
| `packages/shared/test/paths.test.ts`            | 9     |
| `packages/providers/test/providers.test.ts`     | 14    |
| `packages/agent-runtime/test/runtime.test.ts`   | 20    |
| `packages/permissions/test/permissions.test.ts` | 18    |
| `packages/tools/test/tools.test.ts`             | 32    |
| `packages/storage/test/storage.test.ts`         | 19    |
| `packages/models/test/models.test.ts`           | 16    |
| `packages/coding/test/diff-changes.test.ts`     | 14    |
| `packages/coding/test/tests-git.test.ts`        | 17    |
| `packages/memory/test/memory.test.ts`           | 12    |
| `apps/cli/test/runner.test.ts`                  | 12    |

## Manual CLI checks (temp `KIA_HOME`)

| Command                                | Result                                                              |
| -------------------------------------- | ------------------------------------------------------------------- |
| `kia version`, `kia help`              | Printed version and usage                                           |
| `kia doctor`                           | Database ok, workspace ok, model server fail (Ollama not installed) |
| `kia sessions`                         | "No saved sessions."                                                |
| `kia backup`                           | Wrote a backup file under `$KIA_HOME/backups`                       |
| `kia restore <junk file>`              | Rejected, exit 1, database unchanged                                |
| `kia restore` (no file)                | Usage text, exit 2                                                  |
| `kia models` (no Ollama)               | Provider error and recovery hint, exit 1                            |
| `kia models pull llama3.2:3b` (no TTY) | Asks for `--yes`, exit 2; nothing downloaded                        |
| `kia tests`                            | Listed test, typecheck, lint, build, check commands                 |
| `kia tests lint --run --yes`           | Ran `bun run lint`, passed                                          |
| `kia git status                        | suggest                                                             | commit -m` | Worked in a temp repository            |
| `kia git branch <name>`                | Created and listed the branch in a temp repository                  |
| `kia memory mode [off                  | ask                                                                 | auto]`     | Showed `ask`, set `auto`, read it back |
| `kia memory add <text>`                | Saved, duplicate reported, secret refused (exit 1)                  |
| `kia memory list`, `search <text>`     | Listed and found the saved memory                                   |
| `kia memory extract` (no TTY)          | Asked for `--yes`, exit 2, nothing saved                            |
| `kia memory extract --yes`             | Saved 2 candidates; second run found none                           |
| `kia memory delete <id>`               | Deleted; missing id exit 1                                          |

## Not tested (blocked or out of scope)

| Area                                          | Status     | Reason                                         |
| --------------------------------------------- | ---------- | ---------------------------------------------- |
| Real Ollama inference (`kia chat`, `kia ask`) | Not tested | Ollama is not installed in this environment    |
| macOS behavior (paths, shell)                 | Not tested | Linux VM only                                  |
| Tauri desktop build                           | Blocked    | Rust not installed and no desktop app exists   |
| Brand Book visual match                       | Blocked    | Brand Book and logo assets were not delivered  |
| GitHub Actions CI                             | Not tested | Pushed from a worktree; no run result read yet |
| Semantic memory                               | Not tested | Not implemented yet                            |
| Real model download or removal                | Not tested | Needs an Ollama server (not installed here)    |
