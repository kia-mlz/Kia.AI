# Implementation Status

Updated: 2027-01-01

| Area                                                                             | Package                              | Status                       | Evidence                                                                            |
| -------------------------------------------------------------------------------- | ------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------- |
| Monorepo, strict TS, Biome, Bun tests, CI workflow                               | root                                 | Implemented                  | typecheck, lint, 236 tests, build pass                                              |
| Paths and `Result` helpers                                                       | `@kia/shared`                        | Implemented                  | 9 tests                                                                             |
| `ModelProvider`, `EmbeddingProvider`, `FakeProvider`                             | `@kia/providers`                     | Implemented                  | tests in `providers.test.ts`                                                        |
| Cloud API adapter (`CloudProvider`, contract `v1`)                               | `@kia/providers`                     | Implemented (client side)    | `cloud.test.ts`; `gateway.test.ts` against the dev gateway                          |
| Cloud API gateway, contract `v1`                                                 | `apps/cloud-api`                     | Implemented (dev server)     | 11 tests; CLI over real HTTP against the dev-echo backend                           |
| API keys, tenant scope, rate limits, monthly token quota                         | `apps/cloud-api`                     | Implemented (dev)            | gateway tests                                                                       |
| User accounts, login, access/refresh rotation, device sessions                   | `@kia/storage` (schema v6) + gateway | Implemented (dev)            | 6 AuthStore tests + 8 gateway auth tests; Argon2id passwords, hashed tokens, revoke |
| Admin CLI for users, API keys, session revoke                                    | `apps/cloud-api/src/admin.ts`        | Implemented (dev)            | manual run verified                                                                 |
| Usage events (tokens per request, per tenant)                                    | `@kia/storage` + gateway             | Implemented (dev, schema v5) | `usage_events`, `UsageStore`; cost calculation not built                            |
| Remote inference service / GPU workers                                           | —                                    | **Not started**              | design in `CLOUD_ARCHITECTURE.md`, ADR-005                                          |
| Cloud embeddings service                                                         | —                                    | **Not started**              | client call exists (`/v1/embeddings`)                                               |
| PostgreSQL + pgvector, object store, queue, workers                              | —                                    | **Not started**              | ADR-004                                                                             |
| Cost calculation and budget caps                                                 | —                                    | **Not started**              | `CLOUD_COST_MODEL.md`                                                               |
| Local LLM engine (llama.cpp + GGUF)                                              | `@kia/engine`                        | Implemented                  | development/offline mode only                                                       |
| Continuous learning (project/GitHub/web, recall, export)                         | `@kia/learning`                      | Implemented (local)          | 10 tests                                                                            |
| Agent loop, states, limits, cancellation, retries                                | `@kia/agent-runtime`                 | Implemented                  | 20 tests                                                                            |
| Permission modes, workspace boundary, command policy, audit                      | `@kia/permissions`                   | Implemented                  | 18 tests                                                                            |
| File, search, shell, git, project tools + registry                               | `@kia/tools`                         | Implemented                  | 32 tests                                                                            |
| SQLite storage, sessions, migrations (v6), audit, usage events, accounts, backup | `@kia/storage`                       | Implemented                  | 27 tests                                                                            |
| Hardware detection, fit report, resource profiles                                | `@kia/models`                        | Implemented                  | tests in `models.test.ts`                                                           |
| Memory extraction and semantic search                                            | `@kia/memory`                        | Implemented                  | 21 tests; embeddings come from the active provider                                  |
| CLI (`chat`, `ask`, `models`, `engine`, `learn`, `memory`, ...)                  | `apps/cli`                           | Implemented                  | 15 tests; cloud and local selection verified manually                               |
| Desktop UI (React + Vite), KiaDot tokens, local API server                       | `apps/desktop`                       | Partial                      | Tauri shell, streaming, approval dialog missing                                     |
| Coding workflow (diff preview, tests, git help)                                  | `@kia/coding`                        | Implemented                  | 31 tests                                                                            |
| Skills, MCP tools, hooks, plugins                                                | `@kia/extensions`                    | Implemented                  | 13 tests                                                                            |
| Media interfaces and queue                                                       | `@kia/media`                         | Interfaces only              | fake and unavailable backends only                                                  |
| Optional manual MLX fine-tuning                                                  | `@kia/training`                      | Local experiment             | not the product training path (ADR-003)                                             |
| Remote fine-tuning pipeline (Level F)                                            | —                                    | **Not started**              | blocked on approved GPU                                                             |
| Controlled self-evolution (proposals, rollback)                                  | `@kia/learning`                      | Partial                      | knowledge loop only                                                                 |
| Cross-platform desktop packaging                                                 | —                                    | **Not started**              | needs Rust/Tauri, signing certificates                                              |

Removed in V4: `OllamaProvider`, `ModelManager` (Ollama pull/load/unload),
`OLLAMA_HOST` configuration, Ollama documentation. See
`docs/PHASE-0-AUDIT-CLOUD.md` §3.
