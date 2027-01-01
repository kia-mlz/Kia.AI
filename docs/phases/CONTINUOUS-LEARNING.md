# Continuous Learning — Local Knowledge Loop

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objective

Let Kia learn over time from the user's projects, public GitHub repositories,
and web pages, and use that knowledge automatically in answers. The loop is
local, bounded, and safe: fetched content is stored as untrusted reference
data, secrets are skipped, and nothing is sent to a third-party service.

## Honest scope

- Kia grows its **knowledge** automatically: ingest → chunk → embed → recall
  into the system prompt. The model weights do not change by themselves.
- `kia learn export` writes JSONL (knowledge chunks and chat question/answer
  pairs). Weights are never changed automatically, but an optional manual MLX
  fine-tuning path can turn that export into real weight updates and install
  the fine-tuned model (see [MLX-FINETUNE.md](MLX-FINETUNE.md), `kia train`).
- "All of GitHub" is not crawled automatically. Each source is a chosen
  repository (`owner/repo`), web page, project folder, or note. Fetching a
  network source asks for confirmation (`--yes` in scripts). GitHub's public
  API rate limits apply; `GITHUB_TOKEN` raises them.

## Implemented

### Storage (schema v4, `@kia/storage`)

- `knowledge_sources`: kind (`project | github | web | note`), target, title,
  enabled, timestamps, last sync time, last error.
- `knowledge_chunks`: source, path, seq, content, content hash (unique per
  source) with foreign-key cascade.
- `knowledge_embeddings`: chunk, model, dimensions, Float32 BLOB vector.
- `learning_runs`: one row per learning cycle.
- `KnowledgeStore`: add/find/update/remove sources, `replaceChunks` (keeps
  ids for unchanged hashes, deletes stale chunks), keyword search, embedding
  get/set/list/count, run history.

### `@kia/learning`

- `text.ts`: `normalizeText`, `chunkText` (about 1200 chars, 150 overlap,
  drops secret-looking chunks via `@kia/memory`), `htmlToText`, `looksLikeText`.
- `sources.ts`:
  - project: walks a folder, skips `.git`, `node_modules`, build folders,
    lock files, binaries and files over 200 KB; limits to 200 files.
  - web: http/https only, 30 s timeout, text/HTML only, strips scripts/styles.
  - github: `owner/repo` or GitHub URL → default branch → recursive tree →
    raw files. Skips hidden folders, `node_modules`, lock files, images; limits
    to 60 files / 200 KB. Optional `GITHUB_TOKEN`.
  - note: plain text saved directly.
- `syncSource`: collects, chunks, dedupes by hash, saves, embeds new chunks in
  batches of 16 (embedding errors are reported but do not lose the text),
  records `last_synced_at` and `last_error`.
- `learningCycle`: syncs every enabled source and saves a `learning_runs` row.
- `searchKnowledge`: semantic recall via cosine similarity when embeddings
  exist for the model and an embedder is available; keyword recall fills the
  remaining slots, so recall works without an embedding model.
- `buildKnowledgeContext`: formats hits as a labelled reference-data block
  (max 4000 chars) inserted into the system prompt by the CLI chat/ask and the
  desktop API server.
- `indexKnowledge`: embeds saved chunks that lack a vector.
- `exportTrainingData`: JSONL of knowledge chunks and saved conversation pairs.
- `LearningScheduler`: interval loop that never overlaps runs; `unref()`s so it
  does not keep a process alive alone.
- Settings: `learn.embeddingModel` (default `nomic-embed-text-v1.5`),
  `learn.auto` (`on`/`off`), `learn.intervalMinutes` (default 60).

### CLI

| Command                                               | Purpose                                                                 |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `kia learn add <project\|github\|web\|note> <target>` | Add a source                                                            |
| `kia learn [list]`                                    | Sources, chunk counts, last sync and errors                             |
| `kia learn remove <id>`                               | Remove a source and its chunks                                          |
| `kia learn sync [id] [--yes]`                         | Fetch, chunk, save, embed; network sources need `--yes` or a TTY prompt |
| `kia learn search <text> [--semantic]`                | Keyword or semantic search                                              |
| `kia learn index`                                     | Embed chunks that have no vector                                        |
| `kia learn export <file>`                             | Write JSONL training data                                               |
| `kia learn auto [on\|off\|status]`                    | Switch the automatic loop                                               |
| `kia learn daemon [--interval s]`                     | Run the loop on a timer until stopped                                   |
| `kia learn status`                                    | Counts and recent runs                                                  |

- Chat and ask recall knowledge for the user's message and add it to the
  system prompt; the recalled block is marked as reference data and never as
  instructions.
- Desktop API server starts the scheduler when `learn.auto` is `on`.

## Manual verification (temp `KIA_HOME`, native engine, Qwen2.5 0.5B + Nomic)

- Added a small project folder, synced it: `+2 new, 2 embedded`; second sync
  added 0 and kept the chunks; `learning_runs` recorded the cycle.
- Keyword search and semantic search (score 0.586 on an unrelated phrasing)
  returned the README chunk.
- `kia ask` about the project code name answered "KiaDot" from the learned
  chunk on a local model with no Ollama.
- `kia learn daemon --interval 10` ran a cycle and logged the summary.
- `kia learn export` wrote 2 chunk lines and 1 conversation pair.

## Limits and safety

- Fetched text is untrusted: it is labelled as reference data and goes into
  the system prompt with a warning; the agent's permission rules still apply.
- Secret patterns (`looksLikeSecret`) drop matching chunks, but this is a
  pattern check, not a guarantee.
- No automatic weight training; embeddings and retrieval are the learning
  mechanism. Fine-tuning is a manual, external step with the exported file.
- GitHub unauthenticated API allows 60 requests per hour; large repositories
  will be truncated to the configured file and size limits.
