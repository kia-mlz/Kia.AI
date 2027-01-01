# Task Tracker

Updated: 2027-01-01

## Done

- [x] Phase 1 foundation and docs
- [x] `.github/workflows/ci.yml` (was claimed in Phase 1 report, absent from the archive)
- [x] `@kia/providers`: interface, errors, `FakeProvider`, `CloudProvider` (contract `v1`); `OllamaProvider` removed in V4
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

## V4 cloud-first (updated 2027-01-01)

Done:

- [x] Phase 0 audit: `docs/PHASE-0-AUDIT-CLOUD.md` (repo, GitHub capability, Ollama removal map, dependency map, costs, gaps)
- [x] Cloud `ModelProvider`/`EmbeddingProvider` adapter (`CloudProvider`) + tests
- [x] Cloud API gateway development server (`apps/cloud-api`, contract `v1`): API keys, tenant scope, rate limits, monthly token quota, SSE chat stream, embeddings, usage events
- [x] Storage schema v5: `usage_events` + `UsageStore`
- [x] Accounts and sessions (schema v6): Argon2id passwords, hashed API keys, short-lived access tokens, rotating refresh tokens, per-device session list/revoke, admin CLI, `/v1/auth/*` endpoints
- [x] Ollama removed from code, tests, config, help, docs, site
- [x] CLI and desktop API select cloud when `KIA_CLOUD_API_URL` is set; local engine is development fallback
- [x] Architecture docs: `CLOUD_ARCHITECTURE.md`, `ARCHITECTURE_DECISIONS.md`, `INFERENCE_AND_MODEL_SERVING.md`, `CLOUD_COST_MODEL.md`, `SECURITY_BOUNDARIES.md`, `DATA_FLOW.md`
- [x] Email verification and password reset (schema v7): hashed single-use tokens, 24-hour verify link, 30-minute reset link, reset ends all device sessions, 3 requests per email per 15 minutes, `DevMailer` prints links in development; `/v1/auth/verify/*` and `/v1/auth/password/*`
- [x] Desktop cloud account: Settings sign-in card, account state, device session list and revoke, sign-out; local API `/api/account*`; session token replaces the static API key; tokens in memory only (OS keychain pending)
- [x] Self-service API keys: gateway `/v1/auth/keys` list/create and `DELETE /v1/auth/keys/<id>` (sign-in session only), desktop `/api/account/keys*`, API key section in the account card with one-time reveal
- [x] Email link pages served by the gateway (`/verify-email`, `/reset-password`, plain HTML forms, no scripts, CSP) and desktop buttons to resend verification and request a password reset

Open (need user approval or resources):

- [ ] Cloud account, region, credentials, monthly ceiling
- [ ] Email provider and credentials (verification and reset links use `DevMailer` until then)
- [ ] Phase 1 (rest): TLS/reverse proxy, Postgres + pgvector, object store, queue, CI/CD environments
- [ ] Phase 2: remote inference deployment, inference gateway, model registry; first real remote answer on macOS and Windows clients
- [ ] Phase 3: cloud embeddings and hybrid retrieval with citations
- [ ] Phase 4: GitHub App connection, repository selection, incremental indexing
- [ ] Phase 5: web/feed connectors with cloud scheduler and consent registry
- [ ] Phase 6: memory consolidation, skill synthesis, routing evaluation
- [ ] Phase 7: governed remote LoRA/QLoRA pipeline
- [ ] Phase 8: Tauri shell for macOS and Windows, streaming, approval dialogs
- [ ] Phase 9: security review, cost caps, signing, release
- [ ] Official KiaDot brand assets
