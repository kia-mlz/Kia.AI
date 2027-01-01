# Test Report

Date: 2027-01-01. Environment: macOS (Apple Silicon), Bun 1.5.0. Earlier
Phases 2–6 were verified on Linux (cloud VM), Bun 1.3.14.

## Commands and results (Phase 5 desktop UI)

| Check                      | Command                     | Result                                                                                                                                          |
| -------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck                  | `bun run typecheck`         | Passed                                                                                                                                          |
| Lint and format            | `bun run lint`              | Passed                                                                                                                                          |
| Unit and integration tests | `bun test`                  | 218 passed, 0 failed, 14 files                                                                                                                  |
| Build                      | `bun run build`             | Passed: 13 packages (shared, providers, agent-runtime, permissions, tools, storage, models, coding, memory, extensions, media, cli, desktop UI) |
| Desktop UI in browser      | Vite dev + API on 127.0.0.1 | Chat, Brand, Settings screens render; no console errors; `/api/status` and `/api/chat` return real data and provider errors                     |

Test files:

| File                                            | Tests |
| ----------------------------------------------- | ----- |
| `packages/shared/test/paths.test.ts`            | 9     |
| `packages/providers/test/providers.test.ts`     | 17    |
| `packages/agent-runtime/test/runtime.test.ts`   | 17    |
| `packages/permissions/test/permissions.test.ts` | 17    |
| `packages/tools/test/tools.test.ts`             | 27    |
| `packages/storage/test/storage.test.ts`         | 20    |
| `packages/models/test/models.test.ts`           | 22    |
| `packages/coding/test/diff-changes.test.ts`     | 14    |
| `packages/coding/test/tests-git.test.ts`        | 17    |
| `packages/memory/test/memory.test.ts`           | 12    |
| `packages/memory/test/semantic.test.ts`         | 9     |
| `packages/extensions/test/extensions.test.ts`   | 13    |
| `packages/media/test/media.test.ts`             | 9     |
| `apps/cli/test/runner.test.ts`                  | 15    |

## Manual CLI checks (temp `KIA_HOME`)

| Command                                                             | Result                                                              |
| ------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `kia version`, `kia help`                                           | Printed version and usage                                           |
| `kia doctor`                                                        | Database ok, workspace ok, model server fail (Ollama not installed) |
| `kia sessions`                                                      | "No saved sessions."                                                |
| `kia backup`                                                        | Wrote a backup file under `$KIA_HOME/backups`                       |
| `kia restore <junk file>`                                           | Rejected, exit 1, database unchanged                                |
| `kia restore` (no file)                                             | Usage text, exit 2                                                  |
| `kia models` (no Ollama)                                            | Provider error and recovery hint, exit 1                            |
| `kia models pull llama3.2:3b` (no TTY)                              | Asks for `--yes`, exit 2; nothing downloaded                        |
| `kia tests`                                                         | Listed test, typecheck, lint, build, check commands                 |
| `kia tests lint --run --yes`                                        | Ran `bun run lint`, passed                                          |
| `kia git status                                                     | suggest                                                             | commit -m` | Worked in a temp repository                        |
| `kia git branch <name>`                                             | Created and listed the branch in a temp repository                  |
| `kia memory mode [off                                               | ask                                                                 | auto]`     | Showed `ask`, set `auto`, read it back             |
| `kia memory add <text>`                                             | Saved, duplicate reported, secret refused (exit 1)                  |
| `kia memory list`, `search <text>`                                  | Listed and found the saved memory                                   |
| `kia memory extract` (no TTY)                                       | Asked for `--yes`, exit 2, nothing saved                            |
| `kia memory extract --yes`                                          | Saved 2 candidates; second run found none                           |
| `kia memory delete <id>`                                            | Deleted; missing id exit 1                                          |
| `kia memory search persian`                                         | Keyword search still finds the saved memory                         |
| `kia memory search persian --semantic`                              | Provider error, `ollama serve` hint, keyword note, exit 1           |
| `kia memory index`                                                  | Same error path, exit 1 (Ollama not installed)                      |
| `kia memory index --embed-model name`                               | Same error path, exit 1                                             |
| `kia models loaded                                                  | load                                                                | unload`    | Server-down error with `Start Ollama` hint, exit 1 |
| `kia models load x --keep-alive forever`                            | Refused before any request, exit 1                                  |
| `kia models load` (no name)                                         | Usage text, exit 2                                                  |
| `kia plugins` (disabled plugin)                                     | Listed `demo` as disabled with 1 skill and 1 hook                   |
| `kia skills` (disabled plugin)                                      | Listed only user and workspace skills                               |
| `kia plugins enable/disable demo`                                   | Plugin skill appeared and disappeared from `kia skills`             |
| `kia skills show demo-skill`                                        | Printed name, description, and body                                 |
| `kia skills show nope`, `plugins enable nope`                       | Not found, exit 1                                                   |
| `kia plugins foo`                                                   | Usage text, exit 2                                                  |
| `kia media image "a red cat"`                                       | Queued the job, exit 0                                              |
| `kia media run` (default backend `none`)                            | Job failed `unsupported`, clear message and hint, exit 1            |
| `kia media image/edit/understand/audio --run --backend fake`        | Done; fake SVG files in `$KIA_HOME/artifacts`, `[fake ...]` text    |
| `kia media understand nope.png --run --backend fake`                | Failed `not_found`, exit 1                                          |
| `kia media video "a river" --run --backend fake`                    | Failed `unsupported`, exit 1                                        |
| `kia media cancel <id>` / `cancel nope`                             | Cancelled (exit 0) / not found (exit 1)                             |
| `kia media run --backend magic`, `kia media foo`, `kia media image` | Usage text, exit 2                                                  |

## Not tested (blocked or out of scope)

| Area                                          | Status     | Reason                                         |
| --------------------------------------------- | ---------- | ---------------------------------------------- |
| Real Ollama inference (`kia chat`, `kia ask`) | Not tested | Ollama is not installed in this environment    |
| macOS behavior (paths, shell)                 | Not tested | Linux VM only                                  |
| Tauri desktop build                           | Blocked    | Rust not installed and no desktop app exists   |
| Brand Book visual match                       | Blocked    | Brand Book and logo assets were not delivered  |
| GitHub Actions CI                             | Not tested | Pushed from a worktree; no run result read yet |
| Semantic ranking with a real embedding model  | Not tested | Ollama is not installed in this environment    |
| Real model download or removal                | Not tested | Needs an Ollama server (not installed here)    |
