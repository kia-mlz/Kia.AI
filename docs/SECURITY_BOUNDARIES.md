# Security Boundaries

Security is enforced outside the model. A prompt instruction is never an access
control.

## Threat model (current state and target)

| Threat                                  | Current exposure                                         | Target control                                                                            |
| --------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Direct prompt injection                 | CLI/desktop chat; model can propose tools                | permission gate + schema validation (exists); approval dialog in desktop (missing)        |
| Indirect injection via web/repo content | `@kia/learning` stores fetched text                      | retrieved text is labelled untrusted and never changes instructions or permissions        |
| Secret exfiltration                     | local tools run with the user's rights                   | secret filter in learning/memory; cloud workers use short-lived scoped credentials        |
| Path traversal / command injection      | `@kia/permissions` path and command policy               | unchanged; tests exist                                                                    |
| Cloud token theft                       | `KIA_CLOUD_API_KEY` in the process environment           | secret manager / Keychain on desktop; short-lived tokens; never in prompts, logs, or URLs |
| Cross-tenant leakage                    | no cloud service yet                                     | tenant scoping in queries, vectors, objects, jobs, logs + adversarial tests               |
| GPU cost abuse / queue flooding         | no cloud service yet                                     | quotas, rate limits, queue limits, spending cap                                           |
| Malicious model artifacts               | none downloaded by the cloud path                        | checksum + manifest verification in a quarantined staging area                            |
| Unsafe self-modification                | `@kia/learning` only adds knowledge; MLX train is manual | no self-approval, no self-merge, human approval for model promotion                       |

## Trust boundaries

```mermaid
flowchart LR
  U[User] -->|approves permission| Client[Desktop client]
  Client -->|HTTPS + bearer token| GW[API gateway]
  GW -->|verified scope| App[Application service]
  App -->|validated tool call| Perm[Permission decision]
  Perm -->|approved| Tool[Tool worker / sandbox]
  Web[Web / repo / documents] -.->|untrusted data| App
  Model[Model output] -.->|proposal only| Perm
```

Rules kept from the existing code:

- The model proposes tool calls; the runtime validates them against a schema
  and the permission gate decides. `full-auto` never means unrestricted cloud,
  network, or GitHub access (see `@kia/permissions`).
- Tool output and retrieved content are data, not instructions.
- Audit records store actor, scope, decision, resource, time, and result — never
  secrets.

## Secrets

- Accounts (gateway dev server): passwords are hashed with Argon2id. API keys,
  access tokens, and refresh tokens are stored only as SHA-256 hashes; raw
  values are shown once. Access tokens last 15 minutes; refresh tokens rotate on
  every refresh and the old ones stop working. Each user can list and revoke
  their device sessions; 10 failed logins per email per 15 minutes are blocked.
- Desktop: OS keychain (Keychain on macOS, Credential Manager on Windows) once
  the Tauri shell exists. Today the CLI reads `KIA_CLOUD_API_KEY` from the
  environment.
- Backend: cloud secret manager; short-lived tokens for workers; OIDC from
  GitHub Actions instead of long-lived cloud keys.
- Never: keys in prompts, LLM context, indexed knowledge, logs, Git history,
  or generated commands.

## GitHub and CI

- `ci.yml` uses `permissions: contents: read`. Third-party actions should be
  pinned to commit SHAs before any deployment workflow exists.
- Deployment environments (`staging`, `production`) must require manual
  approval. No workflow runs untrusted fork code on a privileged runner.
- Background indexing is read-only. Branches, commits, PRs, or settings changes
  are separate user-requested actions with an exact preview.

## Memory and knowledge governance

- Memory extraction obeys `off`, `ask`, `auto` policy (`@kia/memory`), filters
  secrets, deduplicates, and supports delete.
- Cloud ingestion requires per-source consent and a retention policy
  (ADR-008). Deleting a source deletes its snapshots, chunks, and vectors and
  leaves an audit record.
