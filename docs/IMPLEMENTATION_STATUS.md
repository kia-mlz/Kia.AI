# Implementation Status

Updated: 2027-01-01

| Area                                                                                        | Package              | Status      | Evidence                                                                              |
| ------------------------------------------------------------------------------------------- | -------------------- | ----------- | ------------------------------------------------------------------------------------- |
| Monorepo, strict TS, Biome, Bun tests, CI workflow                                          | root                 | Implemented | `bun run typecheck`, `lint`, `test`, `build` pass                                     |
| Paths and `Result` helpers                                                                  | `@kia/shared`        | Implemented | 9 tests                                                                               |
| `ModelProvider`, `FakeProvider`, Ollama adapter, `EmbeddingProvider`                        | `@kia/providers`     | Implemented | 17 tests; real Ollama not tested here                                                 |
| Agent loop, states, limits, cancellation, retries                                           | `@kia/agent-runtime` | Implemented | 20 tests                                                                              |
| Permission modes, workspace boundary, command policy, audit logs                            | `@kia/permissions`   | Implemented | 18 tests                                                                              |
| File, search, shell, git, project tools + registry                                          | `@kia/tools`         | Implemented | 32 tests                                                                              |
| SQLite storage, sessions, migrations (v3), memory embeddings, media jobs, audit, backup     | `@kia/storage`       | Implemented | 20 tests                                                                              |
| Persistent memory records (keyword search, sources, expiry, duplicates)                     | `@kia/storage`       | Implemented | included in storage tests                                                             |
| Automatic memory extraction from conversations (rules, secret filter, consent modes)        | `@kia/memory`        | Implemented | 12 tests; chat prompt with a real model not tested                                    |
| Semantic memory search (optional local embeddings)                                          | `@kia/memory`        | Implemented | 9 tests; real embedding model not tested here                                         |
| CLI app (`chat`, `ask`, `models`, `sessions`, `memory`, `skills`, `plugins`, `media` ...)   | `apps/cli`           | Implemented | 15 tests; real Ollama not tested here                                                 |
| Desktop UI (React + Vite), KiaDot tokens, local API server; Tauri shell not built           | `apps/desktop`       | Partial     | typecheck, lint, Vite build, browser screens checked; real model and Tauri not tested |
| Model Manager (fit report, consent pull, removal, load/unload, memory use)                  | `@kia/models`        | Implemented | 22 tests; real Ollama load/download not tested here                                   |
| Coding workflow: diff preview, approved changes, test detection/run, git branch/commit help | `@kia/coding`        | Implemented | 31 tests; interactive chat prompt not tested with a real model                        |
| Skills, MCP tools, hooks, plugin discovery with enable/disable                              | `@kia/extensions`    | Implemented | 13 tests; real model session with MCP/hooks not tested here                           |
| Multimodal interfaces and media queue (image, audio, video; fake and unavailable backends)  | `@kia/media`         | Implemented | 9 tests; no real media backend installed or tested                                    |
| Controlled self-evolution                                                                   | —                    | Not started | —                                                                                     |
| Multi-agent orchestration                                                                   | —                    | Not started | —                                                                                     |
| Packaging and macOS distribution                                                            | —                    | Not started | Needs macOS and Apple Developer resources for signing                                 |
