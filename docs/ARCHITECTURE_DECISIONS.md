# Architecture Decisions

Short records of the decisions that shape the cloud-first Kia.AI platform.
Each record lists the decision, why, and what it costs.

## ADR-001 — Cloud-first platform; Ollama removed completely

**Status:** accepted (2027-01-01)

Kia.AI is a cloud-hosted AI platform with thin desktop clients. Inference,
embeddings, indexing, and approved training run on remote infrastructure. The
Ollama adapter, its model manager, CLI wiring, desktop wiring, and documents
were removed in one change (`docs/PHASE-0-AUDIT-CLOUD.md` §3).

**Why:** Master Prompt V4 makes cloud-first the leading architecture; Ollama is
explicitly forbidden; the end-user computer is not the default compute host.

**Cost:** the Ollama-only `ModelManager` (pull/load/unload over Ollama's HTTP
API) was deleted. Local model management now goes through `@kia/engine`.

## ADR-002 — One cloud adapter, versioned gateway contract `v1`

**Status:** accepted

`CloudProvider` in `@kia/providers` is the only network boundary for model
calls. It speaks to the Kia.AI cloud API gateway over HTTPS:

| Call                   | Purpose                                                   |
| ---------------------- | --------------------------------------------------------- |
| `GET /v1/health`       | service readiness and version                             |
| `GET /v1/models`       | models the service offers and their capabilities          |
| `POST /v1/chat/stream` | SSE stream of `text`, `tool_call`, `done`, `error` events |
| `POST /v1/embeddings`  | batch embeddings                                          |

The bearer key is sent only in the `Authorization` header, never in prompts,
logs, or URLs. Every failure maps to a `ProviderError` code with a recovery
hint (`unauthorized`, `quota_exceeded`, `rate_limited`, `model_not_found`,
`invalid_request`, `timeout`, `cancelled`, `provider_unavailable`).

**Why:** one narrow, testable contract keeps the CLI/desktop independent of the
serving engine (vLLM, SGLang, or a future engine) and of the cloud vendor.

## ADR-003 — Local engine and local fine-tuning stay, as development mode

**Status:** accepted

`@kia/engine` (llama.cpp) and `@kia/training` (MLX) stay in the repository, but
they are not the product inference or training path. The CLI and desktop API
use the cloud backend when `KIA_CLOUD_API_URL` is set and fall back to the
local engine only when it is not. `kia models pull|remove|load|unload` apply to
the local development engine only; cloud models are listed read-only.

**Why:** low-cost development and offline tests need a real engine without a
paid cloud. Removing working code would not help the cloud goal.

## ADR-004 — Managed PostgreSQL + pgvector, object store, durable queue

**Status:** proposed; not provisioned

Cloud state moves to managed PostgreSQL with `pgvector` for vectors and
PostgreSQL full-text search for lexical retrieval. Large snapshots, model
weights, adapters, and datasets go to an S3-compatible object store. Background
work uses a durable queue table in PostgreSQL at first (retries, dead-letter,
cancellation) and a managed queue service only when measured load requires it.
SQLite stays for desktop/CLI local state and for migration/export tooling.

**Why:** one multi-user database plus one object store is the smallest setup
that gives tenants, backups, and durable jobs. Avoids Redis/Kubernetes at start.

## ADR-005 — Serving engine selected by benchmark, not by reputation

**Status:** proposed; blocked on an approved GPU

Candidates: vLLM (first), SGLang (alternate). Acceptance before selection:
streaming time-to-first-token, throughput under concurrency, tool-call JSON
reliability, cancellation, Persian output quality on the evaluation set, and
memory fit on one 24 GB GPU. Saying "OpenAI-compatible" is not acceptance.

## ADR-006 — GitHub is the control plane, never the runtime host

**Status:** accepted

GitHub holds code, workflows, ADRs, model manifests, evaluation reports, and
release metadata. GitHub Actions runs finite jobs (CI, image build, evaluation,
deployment). GitHub-hosted GPU runners need an organization on Team or
Enterprise Cloud; the repository owner is a personal User account, so no GPU
runner is available. Persistent inference, queues, databases, and schedulers
live on dedicated cloud infrastructure. No workflow is treated as an API host.

## ADR-007 — Every paid resource is approval-gated with a hard cap

**Status:** accepted

No cloud resource, reservation, subscription, or API key is created without
explicit user approval. Before approval the user gets an itemized estimate,
usage assumptions, scale-to-zero behavior, quotas, and a monthly ceiling. Cost
events are recorded per request (tokens, GPU seconds, storage).

## ADR-008 — Knowledge ingestion needs source-level consent

**Status:** accepted

A reachable URL is not consent. Each source records owner, scopes, consent,
schedule, cursor, retention, and state before any scheduled fetch. Robots
directives, terms, rate limits, and authentication boundaries are respected.
Retrieved text is untrusted data and never changes permissions or instructions.

## ADR-009 — Tenant isolation is enforced in code and data, not prompts

**Status:** accepted

Every row, object key, vector, job, cache entry, and log line carries tenant /
user / project scope. Authorization happens in the API and data layer. Each
data path gets a cross-tenant isolation test.
