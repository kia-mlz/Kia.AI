# Kia.AI Architecture

Status: baseline. Sections are added as phases start.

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
│ providers/                     media/                        │
│  ModelProvider                 MediaBackend                  │
│  Ollama · OpenAI-compat        SD.cpp · ComfyUI · Fake       │
├──────────────────────────────────────────────────────────────┤
│ storage/         SQLite: sessions, messages, audit, jobs     │
├──────────────────────────────────────────────────────────────┤
│ shared/          paths · Result · errors · config types      │
└──────────────────────────────────────────────────────────────┘
```

Dependencies point down only. `agent-runtime` never imports a UI, a specific
provider, or a specific media backend. `shared` imports no other package.

## 2. Key interfaces (planned)

- `ModelProvider`: `chat()`, `stream()`, `countTokens()`, `supportsTools()`,
  `health()`. All tool calls are normalized to one shape.
- `MediaBackend`: `capabilities()`, `generateImage()`, `generateVideo()`,
  `healthCheck()`. Jobs run in a queue and never block chat.
- `ToolDefinition`: name, description, JSON schemas, permission level, timeout,
  `execute()`. Output is summarized and capped before it enters context.
- `PermissionEngine`: decides `allow`, `deny`, or `ask` from the mode, the tool
  permission level, the path, and the command rules.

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

| Decision                                            | Reason                                 | Trade-off                                                                 |
| --------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------- |
| Bun workspaces, no build step for internal packages | Fast, simple, zero config              | Packages are consumed as TypeScript source. Bundling is for release only. |
| `Result<T, E>` at boundaries                        | Expected failures are explicit         | A little more code than exceptions                                        |
| Strict TypeScript with `noUncheckedIndexedAccess`   | Catches real bugs                      | More checks for array access                                              |
| Biome for lint and format                           | One tool, fast, no plugin chain        | Fewer rules than an ESLint plugin set                                     |
| `KIA_HOME` override                                 | Tests never touch the real home folder | One extra environment check                                               |
| Fake provider and fake media backend first          | Every test runs without a model or GPU | Fakes must stay honest: no fake result may look like a real one           |
| Desktop: Tauri target, Rust not installed yet       | Fits the product target                | Desktop build is blocked until Rust is installed                          |
