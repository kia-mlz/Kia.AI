# Phase 0 Audit — Cloud-First Kia.AI (Master Prompt V4)

Date: 2027-01-01. All facts below come from the live checkout, the GitHub API, and
commands run in this session. Nothing was provisioned. Nothing paid was created.

## 1. Repository state

| Item             | Value                                                   |
| ---------------- | ------------------------------------------------------- |
| Remote           | `https://github.com/kia-mlz/Kia.AI.git` (public)        |
| Default branch   | `main`                                                  |
| Commit inspected | `c8d0abf` (newer than `f84d2ab` named in the V4 prompt) |
| Working tree     | clean before this change set                            |
| Runtime          | Bun 1.5.0, macOS (darwin arm64)                         |
| Schema           | SQLite migration version 4                              |

The checkout is newer than the V4 prompt snapshot: commits `f6294cf` (built-in
native LLM engine + continuous learning), `64684c1`/`2eb9ef1` (download
fallback), `698fa99` (desktop resources screen), `c8d0abf` (optional MLX
fine-tuning) were added after `f84d2ab`.

### Package inventory

| Package / app            | Role                                                                  | State after this change                                          |
| ------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `packages/shared`        | paths, `Result` helpers                                               | unchanged                                                        |
| `packages/providers`     | `ModelProvider`, `EmbeddingProvider`, `FakeProvider`, `CloudProvider` | **Ollama adapter removed**, cloud adapter added                  |
| `packages/models`        | hardware detection, fit report, resource profiles                     | **Ollama-coupled `ModelManager` removed**; fit/hardware kept     |
| `packages/engine`        | local llama.cpp runtime + GGUF catalog (`NativeProvider`)             | kept as local development mode                                   |
| `packages/agent-runtime` | agent loop, states, tool orchestration                                | unchanged                                                        |
| `packages/permissions`   | permission engine, command/path policy, audit                         | unchanged                                                        |
| `packages/tools`         | fs, search, shell, git, project tools                                 | unchanged                                                        |
| `packages/coding`        | diff preview, approved changes, tests, git help                       | unchanged                                                        |
| `packages/extensions`    | skills, MCP stdio, hooks, plugins                                     | unchanged                                                        |
| `packages/storage`       | SQLite (§9.1 allows this for local/dev state)                         | unchanged                                                        |
| `packages/memory`        | memory extraction, semantic search                                    | unchanged; embeddings come from the active provider              |
| `packages/learning`      | project/GitHub/web sources, chunks, embeddings, recall                | unchanged; local-first, not cloud                                |
| `packages/training`      | manual MLX fine-tuning on Apple Silicon                               | kept, **not** the V4 training path; see ADR-003                  |
| `packages/media`         | media interfaces + fake/unavailable backends                          | unchanged                                                        |
| `apps/cli`               | `kia` CLI                                                             | Ollama removed; cloud/native selection                           |
| `apps/desktop`           | React/Vite UI + local Bun API server                                  | Ollama removed; cloud/native selection; still not a cloud client |

### Baseline checks before this change

- `bun install`: ok (77 packages)
- `bun run typecheck`: pass
- `bun test`: 250 pass, 0 fail, 19 files

### Checks after this change

- `bun run typecheck`: pass
- `bun run lint`: pass (175 files)
- `bun test`: **236 pass, 0 fail, 20 files** (Ollama adapter tests removed; cloud adapter tests added; `ModelManager` tests removed with the class)
- `bun run build`: pass (15 packages, Vite desktop bundle built)
- Cloud path manual smoke (`KIA_CLOUD_API_URL` set, no server): `kia doctor` prints
  `[fail] Cloud API: Could not reach the Kia.AI cloud API...`; `kia models`
  prints the same normalized error; `kia models pull x` explains that pull is
  local-development only.
- **Not tested:** a real cloud model response (no cloud endpoint or key exists),
  a live gateway, Windows or macOS packaging, real cloud embeddings.

## 2. Implemented / partial / fake / missing

| Capability                                       | State                                                                             | Evidence                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| Provider interface, fake provider, errors        | Implemented, tested                                                               | `packages/providers`                           |
| Cloud API adapter                                | **Implemented, unit-tested with fetch stubs only**                                | `packages/providers/src/cloud.ts`              |
| Cloud API gateway, auth, tenants, quotas         | **Missing**                                                                       | no server code in repo                         |
| Remote inference service                         | **Missing**                                                                       | no deployment or IaC                           |
| Cloud embeddings service                         | **Missing** (adapter side only)                                                   | `CloudProvider.embed` targets `/v1/embeddings` |
| Durable cloud DB, object store, queue, scheduler | **Missing**                                                                       | SQLite only                                    |
| Cloud ingestion workers                          | **Missing** (local `@kia/learning` only)                                          | `packages/learning`                            |
| Local engine (llama.cpp)                         | Implemented, verified on this Mac previously                                      | `@kia/engine`                                  |
| Local MLX fine-tuning                            | Implemented (manual, Apple Silicon)                                               | `@kia/training`                                |
| Desktop UI                                       | Partial: React/Vite + local API; no Tauri shell, no streaming, no approval dialog | `apps/desktop`                                 |
| Brand                                            | Tokens sampled from low-res brand image; logo is an approximation                 | `docs/phases/PHASE-5.md`                       |
| Tests/CI                                         | 236 unit tests; CI runs typecheck/lint/test/build + audit on ubuntu-latest        | `.github/workflows/ci.yml`                     |

## 3. Ollama removal map (all verified removed)

| Location                                    | Was                                                                                | Now                                          |
| ------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| `packages/providers/src/ollama.ts`          | Ollama chat + embed adapter (520 lines)                                            | deleted                                      |
| `packages/providers/src/index.ts`           | exported `OllamaProvider`                                                          | exports `CloudProvider`, `CLOUD_API_VERSION` |
| `packages/providers/test/providers.test.ts` | 11 Ollama tests                                                                    | removed; cloud tests in `cloud.test.ts`      |
| `packages/models/src/manager.ts`            | `ModelManager` using Ollama `/api/pull`, `/api/ps`, `/api/generate`, `/api/delete` | deleted; fit/hardware/profiles kept          |
| `packages/models/test/models.test.ts`       | 17 `ModelManager` tests                                                            | removed                                      |
| `apps/cli/src/main.ts`                      | `OllamaProvider`, `OLLAMA_HOST`, `ollamaUrl()`, Ollama model commands              | cloud/native selection, `runCloudModels`     |
| `apps/cli/src/args.ts`                      | `OLLAMA_HOST`, `KIA_PROVIDER ... ollama` in help                                   | `KIA_CLOUD_API_URL`, `KIA_CLOUD_API_KEY`     |
| `apps/desktop/server.ts`                    | `OllamaProvider`, `OLLAMA_HOST`                                                    | `createProvider` (cloud/native)              |
| Docs, README, site                          | Ollama setup instructions                                                          | rewritten to cloud-first                     |

Search proof: `grep -ri ollama apps packages README.md site docs` finds no active
code reference. Only historical phase reports keep their original text; each
one has a short note that Ollama support was removed in V4.

## 4. Dependency map (provider → runtime → storage → UI)

- `@kia/agent-runtime` depends only on `ModelProvider`, `KiaTool`, permission gate.
- `@kia/providers`: `CloudProvider` (HTTPS/SSE to the Kia.AI gateway) and
  `NativeProvider` (local llama.cpp, dev mode) both implement `ModelProvider`
  and `EmbeddingProvider`.
- `@kia/memory`, `@kia/learning` take any `EmbeddingProvider`. Embeddings now
  come from the active provider: cloud when configured, local engine otherwise.
- `@kia/storage` SQLite stays for local desktop/CLI state (§9.1 permits it).
- `apps/cli` and `apps/desktop/server.ts` are the only places that select a
  provider.

## 5. GitHub capability report (read-only checks)

| Question                     | Evidence                                                                            | Answer                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Owner type                   | `GET /users/kia-mlz` → `"type": "User"`                                             | personal account, not an organization                                                |
| Repo                         | `GET /repos/kia-mlz/Kia.AI` → `private: false`, `default_branch: main`              | public                                                                               |
| Larger runners / GPU runners | GitHub docs: larger runners need an organization on GitHub Team or Enterprise Cloud | **not available** on this personal account                                           |
| Actions quota, billing plan  | `gh` CLI not installed; no `GITHUB_TOKEN` in the environment                        | **NOT VERIFIED**; check github.com/settings/billing                                  |
| Existing workflows           | `ci.yml` (check + audit), `pages.yml`                                               | read; `ci.yml` uses `contents: read` and unpinned major tags (`actions/checkout@v4`) |
| Self-hosted runner           | none                                                                                | —                                                                                    |

Conclusion: a GitHub-hosted GPU runner is not an option here. Persistent
inference and training need a separate cloud GPU provider, approved by the user
first. GitHub stays the control plane.

## 6. Cloud architecture (proposed, see `CLOUD_ARCHITECTURE.md`)

API gateway (HTTPS/WSS, auth, quotas) → application/orchestration service →
inference gateway → private GPU workers; background workers + durable queue for
ingestion, embeddings, evaluation; PostgreSQL + pgvector; S3-compatible object
store for snapshots, weights, adapters; observability. One region, no
Kubernetes at first. Service details and decisions are in
`docs/ARCHITECTURE_DECISIONS.md`.

## 7. Model strategy

- Base model candidates: Qwen2.5 / Qwen3 family (Apache-2.0) for Persian +
  English + tools; verify each exact revision and license on download.
- Serving runtime: evaluate vLLM first (streaming, tools, batching, OpenAI-style
  API), SGLang as alternate. **Not selected until benchmarked** on the chosen GPU.
- GPU sizing: a 7–8B model at 4-bit fits a 24 GB card (L4/A10G class); first
  staging target is one 24 GB GPU with scale-to-zero. No weights were downloaded.

## 8. Training strategy (levels kept distinct)

- RAG/memory/skills change context, not weights.
- Level F (LoRA/QLoRA) needs an approved remote GPU job; nothing is dispatched.
- Level G (continued/foundation pretraining) is a separate, unbudgeted research
  program and is not started.
- The existing local MLX path (`kia train`) stays a manual Apple-Silicon
  experiment and is **not** the product training pipeline.

## 9. Cost scenarios (provisional, unverified — check current price lists)

Assumptions: one region, 7–8B 4-bit model on one 24 GB GPU, staging scale-to-zero.

| Scenario           | Shape                                                                                  | Order of magnitude per month |
| ------------------ | -------------------------------------------------------------------------------------- | ---------------------------- |
| Development        | local dev engine + mocks, no cloud GPU                                                 | $0                           |
| Limited staging    | 1 small API instance + managed Postgres + object store + GPU only during tests (~20 h) | tens of dollars              |
| Minimum production | 1 always-on 24 GB GPU + API + Postgres + object store                                  | several hundred dollars      |
| Growth             | 2+ GPUs, autoscaling, replicas, egress                                                 | low thousands                |

Hard caps required before provisioning: monthly budget ceiling, GPU idle
shutdown, queue concurrency limits, per-user quotas, emergency stop. No resource
is provisioned by this change.

## 10. Desktop, brand, docs status

- macOS/Windows: Tauri 2 shell not built; no installers; no Windows CI job.
- Brand: official logo file not in the repo; current `Logo.tsx` is an
  approximation of a low-resolution brand image. Needs the official asset.
- Stale docs reconciled in this change: `README.md`, `docs/ARCHITECTURE.md`,
  `docs/PROJECT_STATE.md`, `docs/IMPLEMENTATION_STATUS.md`, `docs/ROADMAP.md`,
  `docs/DEVELOPMENT.md`, `docs/TEST_REPORT.md`, `docs/TASK_TRACKER.md`,
  `apps/cli/README.md`, `apps/desktop/README.md`, `packages/*/README.md`,
  `site/index.html`, `CHANGELOG.md`. `docs/PHASE-0-AUDIT.md` is kept as a
  historical record of the original local-first plan.

## 11. First implementation tasks and blockers that need approval

Done in this change: cloud provider adapter, provider selection, Ollama removal,
audit and architecture documents, test updates.

Blocked until the user provides or approves:

1. Cloud provider account, region, billing ceiling, and cloud credentials.
2. The cloud API gateway service itself (needs a host to deploy to).
3. GitHub organization/plan decision if GitHub GPU runners are wanted (not recommended; personal account has none).
4. A hosted GPU inference endpoint and its budget.
5. The official KiaDot brand assets and an Apple Developer ID / Windows signing certificate for installers.
6. Database/object-store provisioning and secret storage.
