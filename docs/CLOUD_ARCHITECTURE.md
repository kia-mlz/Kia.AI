# Cloud Architecture

Status: design accepted (ADR-001 … ADR-009). What exists today: the client side
(`CloudProvider`, backend selection in CLI and desktop API) and a **development
API gateway** in `apps/cloud-api` that implements the `v1` contract on Bun with
SQLite usage events (`apps/cloud-api/README.md`). The production services below
(gateway on cloud compute, inference workers, PostgreSQL/pgvector, object store,
queue, workers) are **not built or provisioned yet**.

## Service boundaries

| Service                           | Owns                                                                                                         | Runs on               |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------- |
| Public API gateway                | HTTPS/WSS entry, auth, rate limits, payload limits, request tracing                                          | public cloud instance |
| Application/orchestration service | conversations, agent runs, project scope, tool authorization, memory retrieval, usage accounting             | cloud instance        |
| Inference gateway                 | routes to the approved model deployment, normalizes streaming, tool calls, cancellation, token usage, errors | private network       |
| GPU inference workers             | model serving (vLLM / SGLang), private, restartable                                                          | cloud GPU VM          |
| Embedding service                 | batch embeddings, dimension and model metadata                                                               | CPU or GPU            |
| Background workers + queue        | source fetch, GitHub sync, chunk, embed, index, evaluate                                                     | cloud instance        |
| Data services                     | PostgreSQL + pgvector, S3-compatible object store                                                            | managed               |
| Control plane                     | model registry, deployments, source registry, feature flags, quotas                                          | application DB        |

```mermaid
flowchart LR
  subgraph Client["Desktop clients (macOS / Windows)"]
    UI[React UI + Tauri shell]
  end
  subgraph Cloud["Cloud (one region)"]
    GW[Public API gateway\nHTTPS/WSS, auth, quotas]
    APP[Application + agent runtime]
    IG[Inference gateway\nprivate]
    GPU[GPU workers\nvLLM / SGLang]
    EMB[Embedding service]
    Q[(Queue / jobs)]
    W[Background workers]
    PG[(PostgreSQL + pgvector)]
    OBJ[(Object store\nsnapshots, weights)]
  end
  GH[GitHub\ncontrol plane]
  UI -->|HTTPS + SSE| GW
  GW --> APP
  APP --> IG --> GPU
  APP --> EMB
  APP --> PG
  APP --> Q --> W
  W --> PG
  W --> OBJ
  W --> EMB
  GH -->|CI, build, deploy jobs| Cloud
```

## Request path

```mermaid
sequenceDiagram
  participant C as Desktop client
  participant G as API gateway
  participant A as App / agent runtime
  participant I as Inference gateway
  participant W as GPU worker
  C->>G: POST /v1/chat/stream + Bearer token
  G->>G: authenticate, authorize tenant, check quota
  G->>A: chat request with verified tenant/user/project
  A->>A: retrieve scoped context, build prompt
  A->>I: model + messages + tools
  I->>W: route to approved deployment
  W-->>I: stream tokens / tool calls
  I-->>A: normalized stream events
  A-->>G: text, tool_call, done (usage)
  G-->>C: SSE events
  A->>A: audit + usage accounting
```

## Client contract (v1)

Implemented in `packages/providers/src/cloud.ts`.

- `GET /v1/health` → `{ ok, version? }`
- `GET /v1/models` → `{ models: [{ id, family?, contextWindow?, supportsTools, supportsVision, supportsEmbedding, supportsStreaming }] }`
- `POST /v1/chat/stream` body `{ model, messages, tools?, temperature?, maxTokens?, stream: true }`.
  Answer is SSE; each `data:` line is JSON `{type:"text",delta}`,
  `{type:"tool_call",call:{id,name,arguments}}`, `{type:"done",finishReason,usage?}`,
  or `{type:"error",code,message}`, followed by `data: [DONE]`.
- `POST /v1/embeddings` body `{ model, input: string[] }` → `{ embeddings: number[][] }`.
- Headers: `authorization: Bearer <key>`, `accept`, `content-type`,
- Accounts (dev gateway): `/v1/auth/login`, `/v1/auth/refresh` (rotation),
  `/v1/auth/logout`, `/v1/auth/me`, `/v1/auth/sessions`. Access tokens last
  15 minutes; refresh tokens 30 days.
  `x-kia-client: desktop/0.1`, `x-kia-request-id: <uuid>`.

The model only proposes tool calls. Validation, permission decisions, and
execution happen in the agent runtime and tool layer, never in the model.

## Tenant isolation

```mermaid
flowchart TD
  T[Verified token] --> U[Tenant / user / project scope]
  U --> DB[(Rows filtered by tenant_id)]
  U --> V[(Vectors filtered by tenant_id, project_id)]
  U --> O[(Object keys tenant/...)]
  U --> Q[(Jobs scoped by tenant)]
  U --> L[Logs and usage events]
```

The client never supplies an authoritative tenant ID; the gateway derives it
from the token. Cross-tenant isolation needs adversarial tests on every path
(§12.3) before any private data enters the platform.

## What is not built yet

The gateway, application service, inference gateway, workers, queue, and data
services above. They need an approved cloud account and budget first
(`docs/CLOUD_COST_MODEL.md`).
