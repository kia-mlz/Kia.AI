# Kia.AI Architecture

Status: cloud-first baseline (V4). See `CLOUD_ARCHITECTURE.md` for the remote
services (designed, not yet built) and `ARCHITECTURE_DECISIONS.md` for the ADRs.

## 1. Layer model

```text
┌──────────────────────────────────────────────────────────────┐
│ apps/            CLI  ·  Desktop (Tauri + React)             │
├──────────────────────────────────────────────────────────────┤
│ agent-runtime/   loop · state · limits · cancellation        │
│                  Planner · Executor (later)                  │
├──────────────────────────────────────────────────────────────┤
│ tools/  permissions/  memory/  skills/  mcp/  evolution/     │
├──────────────────────────────────────────────────────────────┤
│ providers/  engine/            media/  learning/             │
│  ModelProvider NativeProvider  MediaBackend knowledge loop    │
│  Cloud · Fake  llama.cpp(dev)  SD.cpp · Fake  ingest/recall   │
├──────────────────────────────────────────────────────────────┤
│ storage/         SQLite: sessions, audit, jobs, knowledge    │
├──────────────────────────────────────────────────────────────┤
│ shared/          paths · Result · errors · config types      │
└──────────────────────────────────────────────────────────────┘
```

Dependencies point down only. `agent-runtime` never imports a UI, a specific
provider, or a specific media backend. `shared` imports no other package.

## 2. Implemented interfaces (Phases 2–4)

- `ModelProvider` (`@kia/providers`): `chat()`, `stream()`, `listModels()`,
  `health()`, `estimateTokens()`. Implemented by `CloudProvider` (Kia.AI cloud
  API gateway, contract `v1`; the product backend), `NativeProvider`
  (`@kia/engine`: bundled llama.cpp + GGUF models, local development mode),
  and `FakeProvider` (tests). `stream()` yields `text`, `tool_call`, `done`,
  `error`. `EmbeddingProvider` is implemented by `CloudProvider`,
  `NativeProvider`, and `FakeProvider`. Ollama is not supported.
- Continuous learning (`@kia/learning`): sources, chunks and embeddings live
  in SQLite schema v4 (`KnowledgeStore`); recalled knowledge is added to the
  system prompt as labelled reference data; a scheduler runs sync cycles.
- `ToolInvoker` (`@kia/agent-runtime`): `specs()`, `execute({ call, approved,
  signal })`. `ToolRegistry` (`@kia/tools`) implements it for 11 tools.
- `PermissionEngine` (`@kia/permissions`): `decide({ tool, action, path,
  command })` returns `allow`, `ask`, or `deny` with a code and reason.
- `AuditSink`: `record(entry)`. `InMemoryAuditLog` and `JsonlAuditLog` now;
  a SQLite sink comes with storage.
- `PermissionGate` (runtime option): the UI asks the user when a tool returns
  `needs_permission`.

## 2.1 Planned interfaces

- `MediaBackend` (implemented in Phase 9, `@kia/media`): `capabilities()`,
  `healthCheck()`, `generateImage()`, `editImage()`, `understandImage()`,
  `transcribeAudio()`, `generateVideo()`. Jobs run in a persistent SQLite
  queue one at a time and never block chat. Backends so far: `none` and
  `fake`.
- (planned)
- `ToolDefinition`: name, description, JSON schemas, permission level, timeout,
  `execute()`. Output is summarized and capped before it enters context.

## 3. Rules

1. No circular dependencies.
2. No provider imports in the runtime core.
3. No UI imports in the runtime core.
4. No direct database access outside `storage/`.
5. No hidden global state. Dependencies are passed in.
6. Every tool call, permission decision, and media job goes to the audit log.
7. Prompt, skill, and tool output are untrusted data. They never grant
   permissions.

## 4. Design decisions

| Decision                                            | Reason                                              | Trade-off                                                                 |
| --------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| Bun workspaces, no build step for internal packages | Fast, simple, zero config                           | Packages are consumed as TypeScript source. Bundling is for release only. |
| `Result<T, E>` at boundaries                        | Expected failures are explicit                      | A little more code than exceptions                                        |
| Strict TypeScript with `noUncheckedIndexedAccess`   | Catches real bugs                                   | More checks for array access                                              |
| Biome for lint and format                           | One tool, fast, no plugin chain                     | Fewer rules than an ESLint plugin set                                     |
| `KIA_HOME` override                                 | Tests never touch the real home folder              | One extra environment check                                               |
| Fake provider and fake media backend first          | Every test runs without a model or GPU              | Fakes must stay honest: no fake result may look like a real one           |
| Desktop: React + Vite UI now, Tauri shell later     | UI and tokens can be built and checked without Rust | Tauri shell needs Rust; the UI currently runs as a local web app          |
