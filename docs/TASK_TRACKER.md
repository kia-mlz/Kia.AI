# Task Tracker

Updated: 2027-01-01

## Done

- [x] Phase 1 foundation and docs
- [x] `.github/workflows/ci.yml` (was claimed in Phase 1 report, absent from the archive)
- [x] `@kia/providers`: interface, errors, `FakeProvider`, `OllamaProvider`
- [x] `@kia/agent-runtime`: state machine, loop, limits, retries, cancellation, permission gate
- [x] `@kia/permissions`: modes, workspace boundary, command policy, audit logs
- [x] `@kia/tools`: 11 tools and `ToolRegistry`
- [x] `@kia/storage`: SQLite, migrations, settings, projects, sessions, messages, memory, audit sink, tool calls, checkpoints, app events, backup/restore
- [x] `apps/cli`: `chat`, `ask`, `models`, `sessions`, `backup`, `restore`, `doctor`, `ChatRunner`
- [x] Tests for all of the above; typecheck, lint, test, build pass
- [x] Model Manager — compatibility report against detected memory, explicit pull with user consent, removal
- [x] Phase 7: `@kia/coding` — unified diff preview, approved all-or-nothing file changes with conflict checks, test command detection and runs (`run_tests` tool), git status/branch/commit help, CLI `kia tests` and `kia git`
- [x] Coding tests and docs (`docs/phases/PHASE-7.md`)
- [x] Local mirror on macOS: `scripts/mirror.sh`, `bun run mirror`, LaunchAgent `com.kiadot.kia-mirror` every 300 s
- [x] Memory extraction from conversations with user controls: `@kia/memory`, `off`/`ask`/`auto` modes, secret filter, deduplication, CLI `kia memory`
- [x] Semantic memory search with optional local embeddings: schema v2, `MemoryEmbeddingStore`, `EmbeddingProvider`, `kia memory index`, `kia memory search --semantic`
- [x] Model load/unload and measured memory use: `ModelManager.loaded/load/unload`, `kia models loaded|load|unload`, `--keep-alive`
- [x] Phase 8: `@kia/extensions` — skills, MCP stdio tools, `pre_tool_use` hooks, plugin discovery with enable/disable, CLI `kia skills` and `kia plugins`
- [x] Phase 9: `@kia/media` — `MediaBackend` (image understand/generate/edit, audio transcription, video), fake and unavailable backends, schema v3 SQLite media queue with audit records, CLI `kia media`
- [x] Phase 5 (UI part): KiaDot tokens sampled from the brand book, React + Vite desktop UI (chat, brand, settings, light/dark, RTL), local Bun API server, screenshots in `docs/assets`
- [x] Native local engine: `@kia/engine` — llama.cpp runtime manager, GGUF catalog, consent-gated downloads, `NativeProvider` (chat streaming, tool calls, embeddings), default provider without Ollama, CLI `kia engine`/`kia models`/`kia doctor`
- [x] Continuous learning: `@kia/learning` — project/GitHub/web/note sources, chunks, secret filter, embeddings, keyword/semantic recall in chat, schema v4 knowledge tables, JSONL export, scheduler, CLI `kia learn`, desktop background loop
- [x] Tests and docs for engine and learning (`docs/phases/NATIVE-ENGINE.md`, `docs/phases/CONTINUOUS-LEARNING.md`); real local model run on this Mac

## Next

- [ ] Phase 5 (rest): Tauri shell (needs Rust), token streaming in the UI, tool approval dialog, model download UI
- [x] Optional manual MLX fine-tuning from the exported dataset (`kia train`, `phases/MLX-FINETUNE.md`)
- [ ] Automatic scheduled weight fine-tuning (still manual only)
- [ ] Phase 10: evolution — trajectories, skill and prompt proposals, checks, rollback, human approval

## Blocked

- Tauri desktop shell and macOS packaging: need Rust and Apple Developer resources for notarization.
- Exact logo and type rules: need the original Brand Book file at full resolution (the delivered image is 256 × 1600).
- [ ] Remote GitHub mirror to a second repository (needs a destination and a token)
