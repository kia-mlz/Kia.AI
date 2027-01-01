# Changelog

All notable changes to Kia.AI are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Cloud-first architecture (Master Prompt V4): the Kia.AI cloud API is the
  product backend. CLI and desktop API use `CloudProvider` when
  `KIA_CLOUD_API_URL` is set; the local llama.cpp engine is development mode
  (`docs/PHASE-0-AUDIT-CLOUD.md`, `docs/ARCHITECTURE_DECISIONS.md`).

### Removed

- **Ollama support removed completely**: `OllamaProvider`, the Ollama-only
  `ModelManager` (pull/load/unload over the Ollama API), `OLLAMA_HOST`, CLI and
  desktop wiring, help text, docs, and site copy.

### Added

- `apps/cloud-api`: cloud API gateway development server, contract `v1`
  (`/v1/health`, `/v1/models`, `/v1/chat/stream` SSE, `/v1/embeddings`) with
  bearer API keys, tenant scope, rate limits, monthly token quota, request
  validation, and usage events. Backends: `dev-echo` (marked echo, no model)
  and `native` (local engine).
- `@kia/storage` schema v5: `usage_events` table and `UsageStore`.
- `@kia/storage` schema v6 + `AuthStore`: user accounts with Argon2id
  passwords, hashed API keys, 15-minute access tokens, 30-day rotating refresh
  tokens, per-device sessions (list and revoke).
- `apps/cloud-api`: `/v1/auth/login`, `/v1/auth/refresh`, `/v1/auth/logout`,
  `/v1/auth/me`, `/v1/auth/sessions`, `DELETE /v1/auth/sessions/<id>`, login
  failure rate limit, and the operator tool `apps/cloud-api/src/admin.ts`.
- `@kia/storage` schema v7 + email verification and password reset:
  `auth_one_time_tokens` (hashed `kev_` / `krp_` tokens, single use, expiry),
  `auth_users.email_verified_at`, reset ends every device session.
- `apps/cloud-api`: `/v1/auth/verify/request`, `/v1/auth/verify/confirm`,
  `/v1/auth/password/forgot`, `/v1/auth/password/reset`, 3 link requests per
  email per 15 minutes, `emailVerified` in `/v1/auth/me`, and `DevMailer`
  (`src/mail.ts`) that prints links to the log in development.
- Desktop cloud account: `apps/desktop/cloud-session.ts` (`CloudSession`,
  `CloudSessionProvider`), local API `/api/account`, `/api/account/login`,
  `/api/account/logout`, `/api/account/sessions`, `DELETE
  /api/account/sessions/<id>`, `/api/status` field `backend`, and the Settings
  card «حساب ابری Kia.AI». Tokens stay in memory and refresh automatically.
  `/api/chat` uses the signed-in account token instead of `KIA_CLOUD_API_KEY`.
- Self-service API keys: `GET /v1/auth/keys`, `POST /v1/auth/keys`,
  `DELETE /v1/auth/keys/<id>` (sign-in session only; API keys and platform
  keys get `403 forbidden`), desktop `/api/account/keys` routes, and the API
  key section in the account card (list, create with one-time reveal, revoke).
- Gateway email link pages: `GET/POST /verify-email` and `GET/POST
  /reset-password` (plain HTML forms, no scripts, strict CSP, `no-store`,
  escaped output, token pattern check) so verification and reset links work
  end to end. Desktop account card: resend verification email and forgot
  password buttons (`/api/account/verify/request`, `/api/account/password/forgot`).
- `@kia/providers`: `CloudProvider` and contract `v1` (`/v1/health`,
  `/v1/models`, `/v1/chat/stream` SSE, `/v1/embeddings`) with normalized errors
  `unauthorized` and `quota_exceeded`, cancellation, and request IDs.
- Docs: `CLOUD_ARCHITECTURE.md`, `ARCHITECTURE_DECISIONS.md` (ADR-001…009),
  `INFERENCE_AND_MODEL_SERVING.md`, `CLOUD_COST_MODEL.md`,
  `SECURITY_BOUNDARIES.md`, `DATA_FLOW.md`, `PHASE-0-AUDIT-CLOUD.md`.

- `@kia/training` + `kia train`: optional manual MLX fine-tuning on Apple
  Silicon (`train status|setup|prepare|start|list|fuse`). Turns `kia learn
  export` JSONL into MLX chat/text `train.jsonl`/`valid.jsonl`, installs
  `mlx-lm[train]` in a private `~/.kia/trainer/venv` (and optional llama.cpp
  GGUF tools) after consent, trains a LoRA adapter, fuses it, converts to
  GGUF (`f16`/`q8_0`/`q4_k_m`), and can install the result into
  `~/.kia/models`. `@kia/engine` now lists any custom GGUF in the models
  folder as a selectable local model (`docs/phases/MLX-FINETUNE.md`).
- `@kia/engine`: built-in local LLM runtime. Curated GGUF model catalog
  (Qwen2.5 3B/1.5B/0.5B Instruct, Nomic Embed Text v1.5), `EngineManager`
  (consent-gated llama.cpp runtime and model downloads, fit and disk checks,
  remove), and `NativeProvider` (spawns `llama-server` on 127.0.0.1, streams
  chat with tool calls, and embeds). No Ollama dependency. File downloads fall
  back to the system `curl` when the built-in fetch stalls on a file host.
- `@kia/learning`: continuous knowledge loop — project folders, GitHub
  repositories, web pages and notes → chunks → embeddings → recall into chat;
  settings for automatic interval sync, `LearningScheduler`, JSONL training
  data export. Schema v4 tables (`knowledge_sources`, `knowledge_chunks`,
  `knowledge_embeddings`, `learning_runs`) and `KnowledgeStore`.
- CLI: native engine is the default provider; `kia engine status|install|list|pull|remove`,
  `kia learn add|list|remove|sync|search|index|export|auto|daemon|status`,
  `--interval` flag, `KIA_PROVIDER` env; `kia models`, `kia doctor`, chat/ask
  knowledge recall, and the desktop API server use the native engine.
- Desktop UI «منابع و مدل‌ها» screen: add, sync, and remove learning sources
  (project, GitHub, web, note), show chunks, last sync, and errors, toggle the
  automatic loop and interval, and install the llama.cpp runtime plus pull or
  remove GGUF models with live progress. New desktop API endpoints
  `/api/learn/*` and `/api/engine/*`.
- Phase reports `docs/phases/NATIVE-ENGINE.md` and
  `docs/phases/CONTINUOUS-LEARNING.md`.
- `apps/desktop` (`@kia/desktop`): KiaDot design tokens sampled from the Brand
  Book image, React 19 + Vite 7 UI (RTL Persian, light and dark) with Chat,
  Brand, and Settings screens, and a local Bun API server on `127.0.0.1:8787`
  using the CLI packages. Tauri shell not built yet.
- Phase report `docs/phases/PHASE-5.md`, desktop README, and screenshots in
  `docs/assets/`.
- `@kia/media`: `MediaBackend` interface with image understanding, image
  generation, image edit, audio transcription, and video generation;
  `MediaCapabilities`; `MediaError`; `UnavailableMediaBackend` (default,
  clear `unsupported` errors); `FakeMediaBackend` (marked FAKE outputs);
  `MediaQueue` with audit records.
- `@kia/storage`: schema v3 `media_jobs` table and `MediaJobStore`.
- CLI: `kia media [list|image|edit|understand|audio|video|run|cancel]` and
  `--backend none|fake`.
- Phase report `docs/phases/PHASE-9.md`.
- `@kia/extensions`: skills (`SKILL.md` with front matter), plugin discovery
  (`plugin.json` in `$KIA_HOME/plugins` and `<workspace>/.kia/plugins`),
  plugins disabled by default with enable/disable settings, `pre_tool_use`
  hooks (fail-closed), and a minimal stdio MCP client with tools wrapped as
  `mcp__<server>__<tool>` behind the permission engine and audit log.
- CLI: `kia skills [list|show <name>]`, `kia plugins [list|enable|disable]`;
  chat and ask load enabled skills, MCP tools, and hooks.
- `runProcess` accepts extra environment variables.
- Phase report `docs/phases/PHASE-8.md`.
- `@kia/models`: `ModelManager.loaded`, `load`, and `unload` via `/api/ps`
  and `/api/generate` (`keep_alive`), with measured memory use after load.
- CLI: `kia models loaded`, `kia models load <name> [--keep-alive 5m]`, and
  `kia models unload <name>`. Model files stay on disk after unload.
- Phase report `docs/phases/MODEL-RUNTIME.md`.
- GitHub Pages workflow (`.github/workflows/pages.yml`) and a small static
  landing page in `site/`, so GitHub Deployments becomes active after Pages
  is enabled in the repository settings.
- `@kia/providers`: `EmbeddingProvider` and `EmbedRequest` interfaces;
  `OllamaProvider.embed` through `/api/embed`; `FakeProvider.embed` with
  scripted answers or a deterministic hashed vector.
- `@kia/storage`: schema v2 `memory_embeddings` table and
  `MemoryEmbeddingStore`; a changed memory text drops its old vector.
- `@kia/memory`: `cosineSimilarity`, `indexMemories`, `semanticSearch`, and
  the `memory.embeddingModel` setting (default `nomic-embed-text`).
- CLI: `kia memory index [--embed-model]` and
  `kia memory search <text> --semantic [--embed-model]`. Keyword search is
  unchanged. No model is downloaded automatically.
- Phase report `docs/phases/SEMANTIC-MEMORY.md`.
- `@kia/memory`: deterministic memory extraction from user messages (English
  and Persian rules), a secret filter, deduplication, and `off`/`ask`/`auto`
  extraction modes. `MemoryStore.has()` checks for an existing memory.
- CLI: `kia memory [list|search|add|delete|mode|extract]`, `--category` option,
  and memory suggestions (with consent) after chat answers.
- Phase report `docs/phases/MEMORY-EXTRACTION.md`.
- Local macOS mirror: `scripts/mirror.sh` and `bun run mirror` keep a bare
  copy of `origin` at `~/.kia/mirror/Kia.AI.git`. A user LaunchAgent
  `com.kiadot.kia-mirror` runs it every 300 seconds and at login, always from
  the mirror's `main` branch (no installed copy to go stale).
- `@kia/coding`: unified diff preview, all-or-nothing file changes that need
  explicit approval and fail on conflict, project test command detection and
  runs with output summaries, and git status, branch, and commit helpers
  (no push). Includes the `run_tests` agent tool.
- CLI: `kia tests [name] [--run] [--yes] [--timeout ms]` and
  `kia git status | suggest | branch [name] | switch <name> | commit -m <msg>`.
  The chat approval prompt now shows a diff preview for file writes.
- Phase report `docs/phases/PHASE-7.md`.

- `@kia/models`: hardware detection, resource profiles (`low`, `balanced`,
  `high`), model fit report, and a Model Manager that downloads a model only
  after explicit consent and a compatibility and disk check, and removes a
  model only after confirmation.
- CLI: `kia models` now shows a fit report against real memory; new
  `kia models pull <name>` and `kia models remove <name>` with a confirmation
  prompt (`--yes` skips it, `--profile` selects the budget).

- `@kia/storage`: SQLite persistence on `bun:sqlite` with versioned
  migrations, settings, projects, sessions and messages, memory records
  (sources, version, confidence, expiry, duplicate detection, keyword search),
  SQLite audit sink, tool-call history, checkpoints, app events, backup, and
  verified restore.
- `apps/cli`: `kia chat`, `kia ask`, `kia models`, `kia sessions`, `kia backup`,
  `kia restore`, `kia doctor`, `kia help`, `kia version`; `ChatRunner` connects
  provider, agent runtime, tools, permissions, and storage with saved sessions.
- Phase report for Phase 6 and a CLI README.

- `@kia/providers`: provider-independent `ModelProvider` interface,
  `ProviderError`, token estimate, `FakeProvider`, and an Ollama adapter
  (streaming, tool calls, model capabilities, health, cancellation, errors).
- `@kia/agent-runtime`: agent loop with explicit states, step, tool-call,
  retry, and time limits, retry with backoff, cancellation, permission gate,
  and progress events.
- `@kia/permissions`: `suggest`, `ask`, `auto-edit`, and `full-auto` modes,
  workspace boundary with symlink checks, secret-file protection, command
  deny list, in-memory and JSONL audit logs.
- `@kia/tools`: `read_file`, `write_file`, `edit_file`, `list_directory`,
  `search_files`, `search_content`, `run_command`, `inspect_project`,
  `git_status`, `git_diff`, `git_log`, and `ToolRegistry`.
- Project tracking docs: `docs/PROJECT_STATE.md`, `docs/IMPLEMENTATION_STATUS.md`,
  `docs/TASK_TRACKER.md`, `docs/TEST_REPORT.md`, `docs/SECURITY_REPORT.md`.
- Phase reports for Phases 2, 3, and 4.

### Fixed

- Added `.github/workflows/ci.yml`. The Phase 1 report listed it, but the file
  was absent from the delivered repository archive.

### Security

- Tool calls are validated, bounded by the workspace, checked against the
  permission mode, capped in output, timed out, and audited in every mode.

- Phase 1 foundation: Bun workspace monorepo with strict TypeScript.
- `@kia/shared` package with `Result` helpers and Kia home/config/database path
  resolution (`KIA_HOME` override for tests).
- Biome lint and format configuration, root `check` script.
- GitHub Actions CI: typecheck, lint, test, build, and dependency audit.
- Apache-2.0 license and project documentation.
