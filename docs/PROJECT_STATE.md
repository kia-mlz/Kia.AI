# Project State

Updated: 2027-01-01

## Current phase

Phase 7 done (`@kia/coding`: diff preview, approved file changes, project test
detection and runs, git branch and commit help; CLI `kia tests` and `kia git`),
memory extraction done (`@kia/memory`, `kia memory`), optional semantic
memory search done (`EmbeddingProvider`, schema v2, `kia memory index`,
`kia memory search --semantic`), model load/unload with measured memory done
(`kia models loaded|load|unload`), Phase 8 done (`@kia/extensions`:
skills, MCP tools, hooks, disabled-by-default plugins, `kia skills|plugins`),
and Phase 9 done (`@kia/media`: media backend interfaces, fake and unavailable
backends, SQLite media queue, `kia media`).
Phase 5 started from the KiaDot brand book image: `apps/desktop` has the
KiaDot tokens, a React + Vite UI (chat, brand, settings), and a local Bun API
server. The Tauri shell, token streaming, and approval dialog remain.
The built-in native engine is now implemented (`@kia/engine`: llama.cpp runtime
plus GGUF models, default provider, no Ollama needed), and the continuous
learning loop is implemented (`@kia/learning`: project/GitHub/web sources,
chunks, embeddings, recall into chat, training data export, auto loop).
Optional manual MLX fine-tuning is implemented (`@kia/training`, `kia train`:
setup, prepare, LoRA train, fuse, GGUF export, install) and custom GGUFs in the
models folder are selectable local models.
Next: rest of Phase 5 and Phase 10 proposals/rollback; automatic scheduled training.

## Completed

- Phase 0: audit (`docs/PHASE-0-AUDIT.md`, this file corrects one finding:
  the brand book assets were not in the delivered ZIP).
- Phase 1: foundation (`docs/phases/PHASE-1.md`). `.github/workflows/ci.yml`
  was claimed in that report but absent from the archive; it was added.
- Phase 2: providers (`docs/phases/PHASE-2.md`).
- Phase 3: agent runtime (`docs/phases/PHASE-3.md`).
- Phase 4: permissions and tools (`docs/phases/PHASE-4.md`).
- Phase 6: SQLite storage, migrations, memory records, audit sink, backup and
  restore, CLI app (`docs/phases/PHASE-6.md`, `apps/cli/README.md`).
- Model Manager: hardware detection, resource profiles, fit report, consent
  pull, removal (`docs/phases/MODEL-MANAGER.md`).
- Phase 7: coding workflow (`docs/phases/PHASE-7.md`).
- Memory extraction: rule-based candidates from user messages, secret filter,
  deduplication, `off`/`ask`/`auto` modes, CLI `kia memory`
  (`docs/phases/MEMORY-EXTRACTION.md`).
- Semantic memory search: optional local embeddings (`OllamaProvider.embed`),
  schema v2 `memory_embeddings`, `MemoryEmbeddingStore`, `indexMemories`,
  `semanticSearch`, `kia memory index|search --semantic`
  (`docs/phases/SEMANTIC-MEMORY.md`).
- Model load/unload and measured memory use: `ModelManager.loaded/load/unload`,
  `kia models loaded|load|unload`, `--keep-alive`
  (`docs/phases/MODEL-RUNTIME.md`).
- Phase 8: `@kia/extensions` with skills, MCP stdio tools, `pre_tool_use`
  hooks, plugin discovery with explicit enable, and CLI `kia skills` and
  `kia plugins` (`docs/phases/PHASE-8.md`).
- Phase 9: `@kia/media` with `MediaBackend` interfaces for image
  understanding, image generation, image edit, audio transcription, and video
  generation; `none` and `fake` backends; schema v3 `media_jobs` queue with
  audit records; CLI `kia media` (`docs/phases/PHASE-9.md`).
- Phase 5 (UI part): KiaDot color tokens sampled from the Brand Book image,
  React 19 + Vite desktop UI in `apps/desktop` (chat, brand kit, settings,
  RTL Persian, light and dark), local Bun API using the same packages as the
  CLI (`docs/phases/PHASE-5.md`).
- Native engine: `@kia/engine` with bundled llama.cpp runtime manager, GGUF
  model catalog and consent-gated downloads, and `NativeProvider` (streaming
  chat with tool calls, embeddings). CLI `kia engine`, `kia models`, `kia doctor`,
  chat/ask, and the desktop API server use it by default; Ollama is optional
  (`docs/phases/NATIVE-ENGINE.md`).
- Continuous learning: `@kia/learning` with project/GitHub/web/note sources,
  chunking, secret filter, embeddings, keyword and semantic recall, system
  prompt context, JSONL export, `LearningScheduler`, schema v4 knowledge
  tables, and CLI `kia learn` (`docs/phases/CONTINUOUS-LEARNING.md`).

## Verified checks (macOS Apple Silicon, Bun 1.5.0)

- `bun install`: ok
- `bun run typecheck`: ok
- `bun run lint`: ok
- `bun test`: 233 passed, 0 failed (16 files)
- `bun run build`: 15 packages built (includes the Vite desktop UI)
- Schema: latest version 4 (older databases migrate in place).
- Native engine real run on this Mac: llama.cpp b13885 runtime and Qwen2.5
  0.5B + Nomic Embed v1.5 models in a temp `KIA_HOME`; streaming chat and
  768-dim embeddings worked; `kia ask` answered from learned project
  knowledge with no Ollama.
- Continuous learning real run: project sync (+2 chunks, 2 embedded), keyword
  and semantic search, daemon cycle, export JSONL.
- Desktop UI checked in the local browser: Chat, Brand, and Settings screens
  render with no console errors; API returns real status and provider errors.
- CLI manual runs: earlier checks in a temp `KIA_HOME` (`version`, `help`,
  `doctor`, `sessions`, `backup`, bad `restore` rejected, `restore` usage);
  Phase 7 manual runs: `kia tests`, `kia tests lint --run --yes`, and
  `kia git status|suggest|branch|commit -m` in a temp repository.
  Memory manual runs in a temp `KIA_HOME`: `kia memory mode`, `add` (saved,
  duplicate, secret refused), `list`, `search`, `extract` (no `--yes` exit 2,
  `--yes` saved 2, again none), `delete`.
  Semantic manual runs: keyword `search` unchanged; `search --semantic`,
  `index`, and `index --embed-model missing-model` print the provider error,
  the `ollama serve` hint, and the keyword fallback note, exit 1 (Ollama not
  installed).
- Local mirror: first run cloned `origin`, second run updated it, `main` =
  `5856928`. The LaunchAgent loaded and ran through `launchctl`.

Compatibility note: `Not tested` below still applies to real model runs.

## Known bugs and gaps

- Real Ollama was not tested; the default native engine is tested end to end
  with a real local model. The 3B model was not downloaded here (only 0.5B).
- Model weights are not fine-tuned automatically: learning grows the local
  knowledge base and exports training data (`kia learn export`). Fine-tuning
  is an optional manual MLX path (`kia train`, Apple Silicon only); real MLX
  training is not verified in this workspace's automated tests.
- The Brand Book arrived as a 256 × 1600 image. Colors are sampled from it;
  text rules and the exact logo shape are not readable.
- The Tauri desktop shell needs Rust and is not built yet. The UI runs as a
  local web app (`apps/desktop`).
- CI workflow has not run on GitHub (no remote in this sandbox).

## Pending decisions

1. Phase 5 (desktop): the React UI and KiaDot tokens exist in `apps/desktop`.
   The Tauri shell waits for Rust. The CLI is still the main app for now.
2. Semantic memory: local embeddings now work through the built-in engine
   with `nomic-embed-text-v1.5` (the old `nomic-embed-text` name maps to it).
3. OS sandbox for `run_command`: macOS `sandbox-exec` profile is one option.
4. Remote GitHub mirror to a second repository: not set up. The user has no
   second repository yet; the local mirror below covers this for now.

## Publishing rule

After every change, commit the content of the `Kia.AI/` folder as the root of
the repository and push it to `main` at
`https://github.com/kia-mlz/Kia.AI.git`. Run `bun run check` before the push.
Never commit `node_modules`, `dist`, databases, or `.env` files.

## GitHub Pages and Deployments

- `.github/workflows/pages.yml` publishes `site/` with GitHub Pages on every
  push to `main` (and on manual run). It uses the `github-pages` environment,
  so a successful run shows on the GitHub Deployments page.
- State: the first run failed at `actions/configure-pages` because Pages is
  still off (checked on 2027-01-01). A failed `github-pages` deployment is
  listed.
- One-time setting on GitHub: Settings → Pages → Build and deployment →
  Source: GitHub Actions. Until this is on, the workflow fails at the Pages
  steps. After it is on, run the workflow again (push or Actions → Pages →
  Run workflow).

## Local mirror (macOS)

- `scripts/mirror.sh` keeps a bare mirror of `origin` at
  `~/.kia/mirror/Kia.AI.git` (override with `KIA_MIRROR_DIR`). It clones on the
  first run, then runs `git remote update --prune`. It log to
  `~/.kia/mirror.log`.
- `bun run mirror` runs the script by hand.
- A user LaunchAgent `com.kiadot.kia-mirror`
  (`~/Library/LaunchAgents/com.kiadot.kia-mirror.plist`) runs every 300
  seconds and at login. It first updates the mirror, then runs the current
  `scripts/mirror.sh` from the mirror's `main` branch with
  `KIA_MIRROR_SKIP_FETCH=1`. There is no installed copy of the script: a
  change to `scripts/mirror.sh` on `main` is used on the next run. Check it
  with `launchctl list | grep kia-mirror`. Remove it with
  `launchctl bootout gui/$(id -u)/com.kiadot.kia-mirror`.
- The mirror is read-only for the workflow: Kia.AI pushes only to `origin`.
  It updates from GitHub within five minutes after a push.

## Next actions

1. Set up a remote mirror when the user has a second repository.
2. Optional model-assisted memory extraction on top of the rule-based one.
3. Hybrid ranking (keyword plus semantic score) if wanted.
4. Rest of Phase 5: Tauri shell, token streaming, tool approval dialog.
5. Phase 10: evolution (trajectories, proposals, checks, rollback).
6. A real local media backend adapter when one is chosen (image, speech).
