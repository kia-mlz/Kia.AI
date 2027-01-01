# Kia.AI

Kia.AI is a local-first AI agent and personal assistant platform. It runs on your
own computer with local open-weight models. No paid API and no account are needed.

> **Status: early development (Phases 0–4, 6, and 7 complete).** There is a
> working command line app: local Ollama chat with streaming, an agent loop,
> workspace tools with permission modes, SQLite history, memory records with
> user-approved extraction from conversations, optional meaning-based memory
> search with a local embedding model, audit logs, and a coding workflow (diff
> preview, approved changes, project tests, git help). The desktop app and the
> KiaDot design system are not implemented yet. See
> [docs/ROADMAP.md](docs/ROADMAP.md) and
> [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md).

## Principles

- **Local-first.** Text and code run on local models through Ollama or any
  OpenAI-compatible local server. The internet is optional.
- **Independent.** The agent core does not depend on a UI, a model provider, or
  a media backend. Every dependency sits behind a typed interface.
- **Safe by default.** Write, execute, and generate actions need permission or
  quota. Every action is logged.
- **Built for modest hardware.** The primary target is an Apple Silicon Mac with
  16 GB of memory. Optional features fail with a clear message, not a crash.
- **Small MVP first.** A small, working system comes before a wide, unfinished one.

## Planned features

| Area                                                            | Status                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------ |
| Monorepo, strict TypeScript, Bun, tests, lint, CI               | Implemented                                                  |
| `@kia/shared` paths and result helpers                          | Implemented                                                  |
| Model providers (Ollama, fake; OpenAI-compat)                   | Ollama and fake implemented                                  |
| Model manager (fit report, consent pull, remove)                | Implemented                                                  |
| Agent runtime with a tool loop                                  | Implemented                                                  |
| File, search, shell, git tools with permissions                 | Implemented                                                  |
| SQLite sessions, memory, backup and restore                     | Implemented                                                  |
| Memory extraction with consent (`kia memory`)                   | Implemented                                                  |
| Semantic memory search (optional local embeddings)              | Implemented                                                  |
| Skills, MCP tools, hooks, plugins (`kia skills`, `kia plugins`) | Implemented                                                  |
| CLI app (`kia chat`, `ask`, `models`, `doctor`)                 | Implemented                                                  |
| Coding workflow (diff preview, tests, git help)                 | Implemented                                                  |
| Desktop application                                             | Planned                                                      |
| Skills, MCP, hooks                                              | Planned                                                      |
| Image, audio, and video interfaces, media queue (`kia media`)   | Implemented (fake and unavailable backends; no real backend) |
| Controlled self-evolution                                       | Planned                                                      |

## Requirements

- [Bun](https://bun.sh) 1.3 or newer
- macOS, Linux, or Windows
- For local models: [Ollama](https://ollama.com) (optional)

## Quick start (CLI)

```bash
bun install
ollama pull llama3.2:3b                       # one time; needs Ollama
bun apps/cli/src/main.ts doctor               # check database, workspace, model server
bun apps/cli/src/main.ts chat --workspace .   # start a chat
```

See [apps/cli/README.md](apps/cli/README.md) for all commands.

## Development

```bash
git clone https://github.com/kia-mlz/Kia.AI.git
cd Kia.AI
bun install
bun run check   # typecheck + lint + test + build
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details.

## Local mirror (macOS)

`bun run mirror` keeps a bare copy of the repository at
`~/.kia/mirror/Kia.AI.git`. On macOS a LaunchAgent
(`com.kiadot.kia-mirror`) runs the same script every five minutes and at login.
See [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md) for setup and removal.

## Repository layout

```text
Kia.AI/
├── apps/            # Desktop and other user-facing applications
├── packages/        # Reusable libraries (one responsibility per package)
├── docs/            # Architecture, roadmap, phase reports, guides
├── .github/         # CI workflows
└── package.json     # Workspace root
```

## License

[Apache-2.0](LICENSE)
