# Kia.AI

Kia.AI is a local-first AI agent and personal assistant platform. It runs on your
own computer with local open-weight models. No paid API and no account are needed.

> **Status: early development (Phases 0–4, 6–9 complete; Phase 5 partial).**
> There is a working command line app with a **built-in local LLM engine**
> (llama.cpp + GGUF models, no Ollama needed), streaming chat, an agent loop,
> workspace tools with permission modes, SQLite history, memory records,
> local embeddings, and continuous learning from project folders, GitHub
> repositories, and web pages (recall into chat, automatic loop, JSONL
> export), plus an optional manual MLX fine-tuning path (`kia train`) that
> turns that export into real weight updates. A KiaDot desktop UI (React + Vite) and a local API server live in
> `apps/desktop`. See [docs/ROADMAP.md](docs/ROADMAP.md) and
> [docs/PROJECT_STATE.md](docs/PROJECT_STATE.md).

## Principles

- **Local-first.** Text and code run on local models through Kia's built-in
  engine (llama.cpp). No Ollama or paid API is needed. The internet is
  optional; learning uses it only for sources you add and confirm.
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
| Built-in local LLM engine (llama.cpp runtime, GGUF models)      | Implemented (`kia engine`, no Ollama needed)                 |
| Model providers (native, Ollama optional, fake)                 | Implemented                                                  |
| Continuous learning (project/GitHub/web knowledge, recall loop) | Implemented (`kia learn`; weights not auto-trained)          |
| Optional MLX fine-tuning (`kia train`, Apple Silicon)           | Implemented (manual; `docs/phases/MLX-FINETUNE.md`)          |
| Model manager (fit report, consent pull, remove)                | Implemented                                                  |
| Agent runtime with a tool loop                                  | Implemented                                                  |
| File, search, shell, git tools with permissions                 | Implemented                                                  |
| SQLite sessions, memory, backup and restore                     | Implemented                                                  |
| Memory extraction with consent (`kia memory`)                   | Implemented                                                  |
| Semantic memory search (optional local embeddings)              | Implemented                                                  |
| Skills, MCP tools, hooks, plugins (`kia skills`, `kia plugins`) | Implemented                                                  |
| CLI app (`kia chat`, `ask`, `models`, `doctor`)                 | Implemented                                                  |
| Coding workflow (diff preview, tests, git help)                 | Implemented                                                  |
| Desktop UI (React + Vite, KiaDot tokens, `apps/desktop`)        | Partial (Tauri shell pending Rust)                           |
| Image, audio, and video interfaces, media queue (`kia media`)   | Implemented (fake and unavailable backends; no real backend) |
| Controlled self-evolution                                       | Planned                                                      |

## Requirements

- [Bun](https://bun.sh) 1.3 or newer
- macOS, Linux, or Windows
- For local models: no extra app needed. Kia's built-in engine downloads
  llama.cpp and a GGUF model on request (`kia engine install --yes`,
  `kia models pull qwen2.5-3b-instruct --yes`). Ollama is optional.

## Quick start (CLI)

```bash
bun install
bun apps/cli/src/main.ts engine install --yes # one time: llama.cpp runtime (~18 MB)
bun apps/cli/src/main.ts models pull qwen2.5-3b-instruct --yes  # one time: 3B GGUF model
bun apps/cli/src/main.ts models pull nomic-embed-text-v1.5 --yes  # optional: embeddings
bun apps/cli/src/main.ts doctor               # check database, workspace, engine
bun apps/cli/src/main.ts chat --workspace .   # start a chat

# Continuous learning
bun apps/cli/src/main.ts learn add project .
bun apps/cli/src/main.ts learn sync --yes
bun apps/cli/src/main.ts learn auto on
bun apps/cli/src/main.ts learn daemon

# Optional fine-tuning on Apple Silicon (manual, large downloads)
bun apps/cli/src/main.ts learn export data.jsonl
bun apps/cli/src/main.ts train setup --yes
bun apps/cli/src/main.ts train start data.jsonl --yes --iters 300
bun apps/cli/src/main.ts train fuse <run-id> --install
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
