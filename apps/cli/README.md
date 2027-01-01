# @kia/cli

Command line interface for Kia.AI. It connects the model provider, the agent
runtime, the workspace tools, the permission engine, and SQLite storage.

## Run

```bash
bun apps/cli/src/main.ts help
bun apps/cli/src/main.ts doctor
bun apps/cli/src/main.ts models
bun apps/cli/src/main.ts chat --workspace ~/code/my-project --mode ask --model llama3.2:3b
bun apps/cli/src/main.ts ask "List the files in this project" --workspace .
```

Install a model first (one time, with Ollama running):

```bash
ollama pull llama3.2:3b
```

## Commands

| Command                | Purpose                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------- |
| `chat`                 | Interactive chat with streaming and tool approvals                                 |
| `ask <text...>`        | One task, one answer, then exit                                                    |
| `models`               | List models on the local Ollama server with capabilities                           |
| `models pull <name>`   | Download a model after a fit and disk check and your consent (`--yes`)             |
| `models remove <name>` | Remove a model after your confirmation (`--yes`)                                   |
| `tests [name]`         | List detected project test commands; add `--run [--yes] [--timeout ms]` to run one |
| `git status`           | Show changed files in the workspace                                                |
| `git suggest`          | Suggest a commit message from the changed files                                    |
| `git branch [name]`    | List branches, or create and switch to a new branch                                |
| `git switch <name>`    | Switch to an existing branch                                                       |
| `git commit -m <msg>`  | Commit the changed files (never pushes)                                            |
| `sessions`             | List saved conversations                                                           |
| `backup`               | Write a consistent database backup to `~/.kia/backups`                             |
| `restore <file>`       | Restore the database from a backup                                                 |
| `doctor`               | Check database, workspace, and model server                                        |
| `help`, `version`      | Usage and version                                                                  |

## Options and environment

| Item          | Default                                            |
| ------------- | -------------------------------------------------- |
| `--model`     | setting `model`, `KIA_MODEL`, else `llama3.2:3b`   |
| `--mode`      | `ask` (`suggest`, `ask`, `auto-edit`, `full-auto`) |
| `--workspace` | current folder                                     |
| `--session`   | new session                                        |
| `KIA_HOME`    | `~/.kia`                                           |
| `OLLAMA_HOST` | `http://127.0.0.1:11434`                           |

## Chat commands

`/exit`, `/new`, `/mode <mode>`, `/model <name>`, `/help`.

## Coding workflow

- Before a file write or edit, the chat shows a diff preview and asks
  `Allow? [y/N]`.
- `kia tests` detects commands from `package.json` scripts (`test`, `typecheck`,
  `lint`, `build`, `check`), `cargo test`, or `pytest`.
- `kia tests <name> --run` runs the command through the permission mode. Without
  a terminal it needs `--yes`.
- `kia git` never pushes, resets, or force-updates anything.
- The model can call the `run_tests` tool in chat; it goes through the normal
  permission gate and audit log.

## Safety

- The permission mode applies to every tool call. Risky calls ask in the
  terminal before they run.
- Without an interactive terminal, approvals are denied.
- Output from tools is untrusted data and is shown as tool activity.
- Every tool call is written to the local SQLite audit log.

## Test

```bash
bun test apps/cli
```
