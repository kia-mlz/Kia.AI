# Data Flow

Where each kind of data lives today and where it must live in the cloud
platform. Status: target design; only the client-side pieces exist.

## Client → cloud → answer

```mermaid
sequenceDiagram
  participant U as User
  participant D as Desktop client
  participant G as API gateway
  participant A as App service
  participant V as Vector store (pgvector)
  participant M as GPU model

  U->>D: question in Persian or English
  D->>G: POST /v1/chat/stream (Bearer token)
  G->>A: verified tenant / user / project
  A->>A: retrieve user + project memory, scoped to tenant
  A->>V: hybrid query (identifier, lexical, semantic), tenant filter
  V-->>A: chunks with provenance (source, path/URL, revision, date)
  A->>M: messages + system prompt + retrieved evidence
  M-->>A: streamed text + tool proposals
  A->>A: validate + permission check + audit + usage event
  A-->>G: stream events
  G-->>D: SSE
  D-->>U: answer shown with citations
```

## Ingestion pipeline (target)

```mermaid
flowchart LR
  S[Source registry entry\nconsent, scopes, schedule] --> J[Scheduled job]
  J --> C[Auth / scope check]
  C --> F[Fetch with limits]
  F --> P[Policy check\nrobots, allowlist, rate]
  P --> R[Safe parse + secret/PII screen]
  R --> DD[Deduplicate + version]
  DD --> CH[Chunk + metadata/provenance]
  CH --> E[Cloud embeddings]
  E --> I[Tenant-scoped index]
  I --> Q[Retrieval + evaluation]
```

All retrieved content is untrusted data. It must never change system
instructions, tool permissions, or application policy.

## Data inventory

| Data                          | Today                         | Cloud target                                     | Retention                         |
| ----------------------------- | ----------------------------- | ------------------------------------------------ | --------------------------------- |
| Conversations                 | SQLite `~/.kia/kia.sqlite`    | PostgreSQL, per tenant                           | user-controlled delete            |
| User/project memory           | SQLite `memories`             | PostgreSQL                                       | user delete propagates to vectors |
| Knowledge chunks + embeddings | SQLite `knowledge_*`          | PostgreSQL + pgvector                            | per source policy                 |
| Source snapshots              | not stored                    | object store `tenant/source/rev`                 | per source policy                 |
| Model weights / adapters      | local GGUF on the dev machine | object store / model artifact store, checksummed | lifecycle policy                  |
| Usage / cost events           | not recorded                  | PostgreSQL `usage_events`                        | billing window                    |
| Audit records                 | SQLite `audit`                | PostgreSQL `audit_log`                           | compliance window                 |
| Secrets / API keys            | process environment           | OS keychain (desktop) / secret manager (cloud)   | rotated                           |

## Client upload path (target)

Nothing is uploaded automatically. When the user selects a local folder or
repository, the client shows the exact path and file categories, applies
`.gitignore`, `.ignore`, exclusions, secret detection, size limits, and symlink
protection, encrypts the transfer, and associates files with the chosen
project. Sync can be paused or revoked at any time. The whole home directory or
mounted drives are never indexed.

## Tenancy

```mermaid
flowchart TD
  T[Token → tenant, user] --> P[Project scope]
  P --> D[Documents / chunks]
  P --> V[Vectors]
  P --> C[Conversations]
  P --> M[Memories]
  P --> J[Jobs]
  T --> O[Object keys tenant/...]
  T --> A[Audit + usage]
```

Every record carries `tenant_id`; project data also carries `project_id`.
Filtering happens in the data-access layer, not in prompt text.
