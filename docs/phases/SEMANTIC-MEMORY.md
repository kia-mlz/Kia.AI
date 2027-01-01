# Semantic Memory Search

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objectives

Optional meaning-based search over the saved memories, using a local embedding
model. Keyword search (`MemoryStore.search` and `kia memory search <text>`)
must keep working the same way. No model is downloaded automatically.

## Implemented

### `@kia/providers`: local embeddings

- `EmbedRequest` (`model`, `input`, `signal`) and the `EmbeddingProvider`
  interface (`embed(request)` → `Result<number[][], ProviderError>`).
- `OllamaProvider.embed`: calls `POST /api/embed` with `{ model, input }`,
  checks that the answer has one finite, same-size vector per input, and maps
  HTTP, transport, and shape failures to `ProviderError` (a missing model is
  `model_not_found` with the "pull the model first" recovery hint). Empty input
  makes no request.
- `FakeProvider.embed`: scripted answers for tests (`embeddings` option), or a
  deterministic 16-slot bag-of-words vector (`fakeHashedVector`) shared by the
  tests.
- No download: the embedding model must already be on the local Ollama server,
  for example `ollama pull nomic-embed-text`.

### `@kia/storage`: vector storage

- Schema migration v2 adds `memory_embeddings (memory_id PRIMARY KEY REFERENCES
  memories(id) ON DELETE CASCADE, model, dimensions, vector BLOB, created_at)`.
  Existing databases migrate from v1 without data loss.
- `MemoryEmbeddingStore`: `get`, `set` (replace, validates finite non-empty
  vector), `delete`, `deleteAll`, `count`. Vectors are stored as Float32 BLOBs.
- `MemoryStore.update` removes the stored vector when the memory text changes,
  so a stale vector is never used. Deleting a memory removes its vector by
  foreign key cascade.
- Keyword search is untouched.

### `@kia/memory`: indexing and search

- `cosineSimilarity(a, b)`: returns 0 for different sizes or zero vectors.
- `indexMemories(embedder, embeddings, memories, { model, category?,
  projectId?, batchSize?, signal? })`: embeds memories that have no vector or
  a vector from a different model, in batches (default 16 per request), and
  saves them. A provider error stops the run and returns the error; nothing
  from the failing batch is saved.
- `semanticSearch(embedder, embeddings, memories, query, { model?, category?,
  projectId?, limit?, minScore?, signal? })`: embeds the query, compares only
  vectors from the chosen model with the same size, filters by category,
  project, and `minScore` (default 0), and returns hits sorted by score. An
  empty query makes no request.
- `getEmbeddingModel(settings)` / `setEmbeddingModel(settings, name)`: setting
  `memory.embeddingModel`. Default model: `nomic-embed-text`. An empty saved
  value falls back to the default. `DEFAULT_EMBEDDING_MODEL` is exported.

### CLI

- `kia memory index [--category c] [--embed-model name]`: builds missing local
  embeddings for saved memories. Prints how many were embedded and how many
  were already up to date. Saves the model name when `--embed-model` is given.
- `kia memory search <text> --semantic [--category c] [--embed-model name]`:
  indexes missing memories first (lazy), searches by meaning, and prints
  `id  [category]  content  (score 0.123)`.
- `kia memory search <text>` without `--semantic` is the same keyword search
  as before.
- When the embedding provider fails (for example Ollama is not running or the
  model is missing), the CLI prints the error, the recovery hint, the pull
  command for a missing model, and notes that keyword search still works. Exit
  code 1.

## Tests

- `bun test packages/providers`: 17 tests (2 new: Ollama `/api/embed` request
  and answer validation, empty input, missing model and bad shapes;
  FakeProvider scripted, mismatch, hashed, empty input).
- `bun test packages/storage`: 20 tests (1 new: migration v2 applied, store
  roundtrip, replace, validation, vector dropped on text update, cascade on
  memory delete).
- `bun test packages/memory`: 21 tests (9 new in `semantic.test.ts`:
  cosine similarity edge cases, index once and skip, rebuild for another
  model, batching, category filter, provider error saves nothing, ranking by
  meaning, other-model vectors ignored, empty query, limit, minScore, category,
  memories without a vector skipped, provider error, keyword search unchanged,
  embedding model setting).
- `bun test apps/cli`: 12 tests (the `memory` argument test now also checks
  `--semantic` and `--embed-model`).
- Full suite: 187 passed, 0 failed in 12 files.
- Manual CLI runs on macOS in a temp `KIA_HOME`: keyword `memory search`
  found the saved memory and returned "No matching memories." for a miss.
  `memory search ... --semantic`, `memory index`, and `memory index
  --embed-model missing-model` printed the provider error, the `ollama serve`
  hint, and the keyword fallback note, exit 1.
- Not tested: real embeddings and semantic ranking with an embedding model.
  Ollama is not installed on this machine. The ranking path is covered by
  tests with `FakeProvider` and a stub embedder.

## Known limitations

- Semantic search needs an embedding model on the local Ollama server. It is
  optional; nothing is downloaded by Kia.AI.
- `indexMemories` reads at most 200 memories per run (the `MemoryStore.list`
  limit). Vector search compares the same set.
- Embeddings are stored per memory with one model. Changing the model rebuilds
  them on the next index run and old vectors are replaced.
- No re-ranking, chunking, or hybrid score mixing yet. Keyword search and
  semantic search are separate commands.
