# Kia.AI

Kia.AI is a local-first AI agent and personal assistant platform. It runs on your
own computer with local open-weight models. No paid API and no account are needed.

> **Status: early development (Phase 1 complete).** The foundation is in place.
> Model providers, the agent runtime, tools, memory, and the desktop app are not
> implemented yet. See [docs/ROADMAP.md](docs/ROADMAP.md) for what is planned.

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

| Area                                              | Status      |
| ------------------------------------------------- | ----------- |
| Monorepo, strict TypeScript, Bun, tests, lint, CI | Implemented |
| `@kia/shared` paths and result helpers            | Implemented |
| Model providers (Ollama, OpenAI-compatible, fake) | Planned     |
| Agent runtime with a tool loop                    | Planned     |
| File, search, and shell tools with permissions    | Planned     |
| SQLite memory and session persistence             | Planned     |
| Desktop application                               | Planned     |
| Skills, MCP, hooks                                | Planned     |
| Image, video, and audio backends                  | Planned     |
| Controlled self-evolution                         | Planned     |

## Requirements

- [Bun](https://bun.sh) 1.3 or newer
- macOS, Linux, or Windows
- For local models: [Ollama](https://ollama.com) (optional)

## Development

```bash
git clone https://github.com/kia-mlz/Kia.AI.git
cd Kia.AI
bun install
bun run check   # typecheck + lint + test + build
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for details.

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
