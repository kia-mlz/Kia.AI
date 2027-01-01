# Kia.AI

Kia.AI is a cloud-first AI agent and personal assistant platform with desktop
clients for macOS and Windows. The AI runs on remote cloud infrastructure; the
desktop app and CLI are interfaces. Ollama is not used.

> **Status: cloud foundation started (V4).** The repository holds a Bun/TypeScript
> monorepo with a cloud API adapter (`CloudProvider`), the agent runtime, tools
> and permissions, SQLite local state, memory, continuous learning, a React +
> Vite desktop UI, and a CLI. The cloud services (API gateway, remote inference,
> PostgreSQL/pgvector, object store, workers) are **designed but not built yet**;
> they need an approved cloud account and budget. Until `KIA_CLOUD_API_URL` is
> set, the CLI and desktop API fall back to a local development engine
> (llama.cpp). See [docs/PHASE-0-AUDIT-CLOUD.md](docs/PHASE-0-AUDIT-CLOUD.md)
> and [docs/CLOUD_ARCHITECTURE.md](docs/CLOUD_ARCHITECTURE.md).

## Principles

- **Cloud-first.** Model inference, embeddings, indexing, and approved training
  run on remote cloud infrastructure. End-user computers are clients, not the
  default AI compute host.
- **No Ollama.** Ollama code, configuration, and instructions were removed.
- **GitHub is the control plane.** Source, workflows, CI/CD, model manifests,
  and audit history live in GitHub. Persistent services run on cloud compute;
  a GitHub Actions job is never a permanent API host.
- **Safe by default.** The model proposes tool calls; Kia.AI validates and
  authorizes them. Every action is logged.
- **Honest labels.** Retrieval, memory, skills, and fine-tuning are different
  things and are described as such.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layer model,
[docs/CLOUD_ARCHITECTURE.md](docs/CLOUD_ARCHITECTURE.md) for the cloud
services, [docs/INFERENCE_AND_MODEL_SERVING.md](docs/INFERENCE_AND_MODEL_SERVING.md)
for the inference contract, and [docs/ARCHITECTURE_DECISIONS.md](docs/ARCHITECTURE_DECISIONS.md)
for the decisions (ADR-001 … ADR-009).

## What exists today

| Area                                                                     | Status                                                   |
| ------------------------------------------------------------------------ | -------------------------------------------------------- |
| `@kia/providers`: `CloudProvider`, `FakeProvider`, typed `ModelProvider` | Implemented; cloud adapter tested with fetch stubs only  |
| Cloud API gateway (`apps/cloud-api`, contract `v1`)                      | Development server: auth, tenants, limits, usage events  |
| Remote inference service, cloud embeddings, PostgreSQL/pgvector          | **Not built** (blocked on cloud account)                 |
| `@kia/engine`: local llama.cpp engine                                    | Development / offline mode                               |
| CLI (`apps/cli`)                                                         | Implemented; cloud or local backend                      |
| Desktop UI (`apps/desktop`, React + Vite) and local API                  | Partial; Tauri shell, streaming, approval dialog pending |
| Agent runtime, permissions, tools, coding workflow                       | Implemented                                              |
| SQLite storage, memory, semantic search, backup/restore                  | Implemented (local state)                                |
| Continuous learning (project/GitHub/web sources, recall)                 | Implemented locally; cloud ingestion not built           |
| Skills, MCP tools, hooks, plugins                                        | Implemented                                              |
| Optional MLX fine-tuning (`kia train`, Apple Silicon)                    | Manual local experiment, not the product training path   |
| Media interfaces and queue                                               | Interfaces + fake/unavailable backends                   |

## Quick start (CLI)

```bash
bun install

# Cloud backend (product path)
export KIA_CLOUD_API_URL=https://api.kia.ai
export KIA_CLOUD_API_KEY=<your key>
bun apps/cli/src/main.ts doctor
bun apps/cli/src/main.ts chat --workspace .

# Local development backend (no cloud account)
bun apps/cli/src/main.ts engine install --yes
bun apps/cli/src/main.ts models pull qwen2.5-3b-instruct --yes
bun apps/cli/src/main.ts chat --workspace .
```

See [apps/cli/README.md](apps/cli/README.md) for all commands.

## Development

```bash
git clone https://github.com/kia-mlz/Kia.AI.git
cd Kia.AI
bun install
bun run check   # typecheck + lint + test + build
```

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Repository layout

```text
Kia.AI/
├── apps/            # CLI, desktop, cloud API gateway (dev)
├── packages/        # Reusable libraries (one responsibility per package)
├── docs/            # Architecture, audits, ADRs, phase reports
├── .github/         # CI and Pages workflows
└── package.json     # Workspace root
```

## License

[Apache-2.0](LICENSE)
