# Phase 2 — Local AI Infrastructure

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## Objectives

Implement the provider-independent `ModelProvider` interface and the first local
inference adapter (Ollama), with a deterministic `FakeProvider` for tests.

## Implemented

- `@kia/providers`: types (`ChatMessage`, `ToolCall`, `ToolSpec`, `StreamEvent`,
  `ModelInfo`, `ModelProvider`), `ProviderError` with stable codes and recovery
  hints, token estimation, `OllamaProvider`, `FakeProvider`.
- Ollama adapter: `/api/version` (health), `/api/tags` + `/api/show` (models
  with capability flags and context window), `/api/chat` with NDJSON streaming,
  tool calls, tool results, usage, cancellation, timeout, and error mapping
  (404 → `model_not_found`, 500 → `provider_unavailable`, caller abort →
  `cancelled`, abort on timeout → `timeout`).
- No model download happens automatically. No cloud service is used.

## Architecture notes

- The runtime never imports `OllamaProvider`; it imports only the interface.
- Capability flags come from Ollama `/api/show`, not from the model name.
- `fetch` is injectable, so tests run without a server.

## Tests

- `bun test packages/providers`: 14 tests passed (FakeProvider streaming, tool
  calls, failures, health; Ollama NDJSON stream, request body, error mapping,
  cancellation, model capabilities, health).
- Not tested: a real Ollama server on this machine. Ollama is not installed in
  the build environment.

## Known limitations

- Token estimation is a character heuristic (~4 chars per token).
- Only the Ollama adapter exists. OpenAI-compatible local servers can be added
  as a second adapter in the same package.
- Model installation, pull progress, and integrity checks belong to the Model
  Manager (not started).
