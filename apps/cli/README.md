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

| Command                                           | Purpose                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `chat`                                            | Interactive chat with streaming and tool approvals                                 |
| `ask <text...>`                                   | One task, one answer, then exit                                                    |
| `models`                                          | List models on the local Ollama server with capabilities                           |
| `models pull <name>`                              | Download a model after a fit and disk check and your consent (`--yes`)             |
| `models remove <name>`                            | Remove a model after your confirmation (`--yes`)                                   |
| `models loaded`                                   | Show models in memory with real memory use                                         |
| `models load <name>`                              | Load an installed model into memory (`--keep-alive 5m`)                            |
| `models unload <name>`                            | Remove a model from memory; files stay on disk                                     |
| `tests [name]`                                    | List detected project test commands; add `--run [--yes] [--timeout ms]` to run one |
| `git status`                                      | Show changed files in the workspace                                                |
| `git suggest`                                     | Suggest a commit message from the changed files                                    |
| `git branch [name]`                               | List branches, or create and switch to a new branch                                |
| `git switch <name>`                               | Switch to an existing branch                                                       |
| `git commit -m <msg>`                             | Commit the changed files (never pushes)                                            |
| `sessions`                                        | List saved conversations                                                           |
| `memory`                                          | List saved memories (`--category` filters the list)                                |
| `memory search <text>`                            | Search memories by keyword (add `--semantic` for meaning)                          |
| `memory index`                                    | Build local embeddings for saved memories (optional)                               |
| `memory add <text>`                               | Add a memory by hand (`--category`, default `user`)                                |
| `memory delete <id>`                              | Delete one memory                                                                  |
| `memory mode [off\|ask\|auto]`                    | Show or set automatic memory extraction                                            |
| `memory extract [--session id] [--yes]`           | Find memory candidates in a saved session                                          |
| `skills [list]`, `skills show <name>`             | List skills or show one                                                            |
| `plugins [list]`                                  | List plugins (`plugin.json` folders) and their state                               |
| `plugins enable <name>`, `plugins disable <name>` | Turn a plugin's skills, MCP tools, and hooks on or off                             |
| `media [list]`                                    | List media jobs and their state                                                    |
| `media image <prompt>`                            | Queue an image generation job (add `--run`)                                        |
| `media edit <file> <instruction>`                 | Queue an image edit job (add `--run`)                                              |
| `media understand <file> [question]`              | Queue an image understanding job (add `--run`)                                     |
| `media audio <file>`                              | Queue an audio transcription job (add `--run`)                                     |
| `media video <prompt>`                            | Queue a video generation job (add `--run`)                                         |
| `media run`                                       | Process queued media jobs one at a time (`--backend none\|fake`)                   |
| `media cancel <id>`                               | Cancel a queued media job                                                          |
| `backup`                                          | Write a consistent database backup to `~/.kia/backups`                             |
| `restore <file>`                                  | Restore the database from a backup                                                 |
| `doctor`                                          | Check database, workspace, and model server                                        |
| `help`, `version`                                 | Usage and version                                                                  |

## Options and environment

| Item            | Default                                                                   |
| --------------- | ------------------------------------------------------------------------- |
| `--model`       | setting `model`, `KIA_MODEL`, else `llama3.2:3b`                          |
| `--semantic`    | Search memories by meaning (needs a local embedding model)                |
| `--embed-model` | setting `memory.embeddingModel`, else `nomic-embed-text`                  |
| `--keep-alive`  | `5m`; how long a loaded model stays in memory (`kia models load`)         |
| `--backend`     | setting `media.backend`, else `none` (`none` = no backend, `fake` = test) |
| `--mode`        | `ask` (`suggest`, `ask`, `auto-edit`, `full-auto`)                        |
| `--workspace`   | current folder                                                            |
| `--session`     | new session                                                               |
| `KIA_HOME`      | `~/.kia`                                                                  |
| `OLLAMA_HOST`   | `http://127.0.0.1:11434`                                                  |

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

## Memory

- Automatic extraction reads only your messages. Rules match English and
  Persian statements (name, preferences, habits, "remember ...").
- Modes: `off`, `ask` (default: show each candidate and ask `Save this memory?`),
  `auto`. Change with `kia memory mode <mode>`.
- `kia ask` saves only in `auto` mode. Text that looks like a password or
  token is never suggested or saved.
- `kia memory extract` scans a saved session and asks before saving. Without a
  terminal it needs `--yes`.
- `kia memory search <text> --semantic` searches by meaning with a local
  embedding model on Ollama. It builds missing vectors first. Install the model
  yourself, for example `ollama pull nomic-embed-text`; Kia.AI never downloads
  it. If the model server is down or the model is missing, the command prints
  the reason and says that keyword search still works.

## Extensions (skills, MCP, hooks, plugins)

- Skills are Markdown files with `name` and `description` front matter in
  `~/.kia/skills/` or `<workspace>/.kia/skills/`. In chat they go into the
  system prompt.
- Plugins are folders with `plugin.json` in `~/.kia/plugins/` or
  `<workspace>/.kia/plugins/`. They are **disabled by default**. A disabled
  plugin adds nothing.
- An enabled plugin can provide `skills/*.md`, MCP servers (`mcp: { name:
  { command, args, env } }`), and `hooks: [{ event: "pre_tool_use", command,
  args, timeoutMs }]`.
- MCP tools appear in chat as `mcp__<server>__<tool>`. Every call goes
  through the permission mode and the audit log; Suggest denies, Ask and
  Auto-Edit ask first.
- `pre_tool_use` hooks run before the approval prompt with the minimal
  environment plus `KIA_TOOL_NAME`, `KIA_TOOL_ARGS`, `KIA_HOOK_EVENT`, and
  `KIA_WORKSPACE`. Exit code 0 allows; exit code 2 denies with the first line
  of stderr as the reason; any other result denies.

## Media

- Media jobs are stored in SQLite and run one at a time. Chat is never blocked.
- The default backend is `none`: every action fails with a clear
  `unsupported` error. `--backend fake` is a test backend; its files are SVG
  files marked FAKE and its text starts with `[fake ...]`.
- Generated files go to `$KIA_HOME/artifacts`.
- Video generation is off by default and is expected to be unsupported on
  16 GB Apple Silicon.
- Each processed job writes one audit record and stays in the job history.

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
