# Native Engine — Built-in Local LLM Runtime

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objective

Run a complete local LLM inside Kia.AI without Ollama. Kia downloads an open
GGUF model and a llama.cpp runtime once (with explicit consent), starts them
itself, and talks to them over a local OpenAI-compatible HTTP API. No paid API
and no external model server are needed.

## Implemented

### `@kia/engine`

- Curated model catalog (`src/catalog.ts`): Qwen2.5 Instruct 3B / 1.5B / 0.5B
  (Q4_K_M, chat + tools) and Nomic Embed Text v1.5 (Q4_K_M, embeddings), each
  with its public Hugging Face URL and size. Open weights, Apache-2.0 / MIT
  style licenses as published by their authors.
- `EngineManager`:
  - Paths: `$KIA_HOME/engine/llama-<release>/llama-server` and
    `$KIA_HOME/models/*.gguf`.
  - `installRuntime({ confirmed })`: downloads the pinned llama.cpp macOS
    arm64 release (`b13885`, ~18 MB) from GitHub, checks archive paths for
    traversal, and unpacks it with the system `tar`. Refuses without consent.
  - `pullModel(id, { confirmed, profile })`: checks consent, memory fit
    (`@kia/models` fit report), and free disk; streams to a `.part` file with
    progress; checks the received size; renames on success. Never downloads
    automatically.
  - `removeModel(id, { confirmed })`, `installedModels()`, `status()`.
  - Errors: `EngineError` with stable codes and recovery hints.
- `NativeProvider` (implements `ModelProvider` and `EmbeddingProvider`):
  - Starts `llama-server --model <gguf> --host 127.0.0.1 --port <free> -c 8192
    --no-ui` for chat, and `--embedding --pooling mean` for embeddings.
  - Waits for `/health`, talks `/v1/chat/completions` (SSE streaming, tool
    calls, usage) and `/v1/embeddings`.
  - Stops the previous chat/embedding server when switching models and stops
    all servers with `close()`.
  - `health()` reports the runtime version; missing runtime or model gives a
    clear `provider_unavailable` / `model_not_found` error with the install
    command as recovery.
  - Tests can point it at a fake OpenAI-compatible server with `baseUrl`.

### Integration

- CLI provider selection: the native engine is the default. `KIA_PROVIDER=ollama`
  or the `provider=ollama` setting keeps the old Ollama adapter. `resolveProvider`
  is in `apps/cli/src/main.ts`; the native provider is closed before exit.
- `kia engine status | install | list | pull <id> | remove <id>`. `kia models`
  uses the native engine for `list`, `pull`, `remove` and explains that models
  load on demand (`load`/`unload` are Ollama-only).
- `kia doctor` checks the engine runtime and installed models.
- Desktop API server (`apps/desktop/server.ts`) uses `NativeProvider` by
  default; `/api/status` shows the engine and `/api/models` lists installed
  GGUF models. Ollama is only used when it is selected explicitly.
- Embeddings: `kia memory index`, `kia memory search --semantic`, and knowledge
  learning use `NativeProvider.embed`. The old alias `nomic-embed-text` maps to
  the installed `nomic-embed-text-v1.5`.

## Manual verification on this Mac (M3 Pro, 16 GB, macOS)

- Downloaded llama.cpp `b13885` binary archive from GitHub and the Qwen2.5 0.5B
  instruct and Nomic Embed v1.5 GGUF models into a temp `KIA_HOME`.
- `llama-server` answered `/v1/chat/completions` ("سلام، به خوب!") and
  `/v1/embeddings` (768-dimension vectors) when started by Kia's provider.
- `kia engine status`, `kia models`, and `kia doctor` reported the runtime and
  two installed models.
- `kia ask "In one short sentence, what is the code name of this project?"` in
  a temp workspace answered: "The code name of this project is KiaDot."
  (using knowledge learned from the workspace, see `CONTINUOUS-LEARNING.md`).

## Limits

- Automatic runtime install is implemented for macOS Apple Silicon only.
  Other platforms report `unsupported_platform`.
- The 3B model is the default recommendation; the 0.5B model was used for the
  real test above. The 3B/1.5B downloads were not run here (slow network),
  only their manager paths are unit-tested.
- Tool calling quality depends on the model. The engine passes the tools in
  OpenAI format; the Qwen2.5 chat template supports them.
- The runtime and models are open-weight artifacts fetched at install time;
  Kia itself does not train base weights (see `CONTINUOUS-LEARNING.md`).
