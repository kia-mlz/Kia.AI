# Project State

Updated: 2026-12-31

## Current phase

Phase 6 done (storage, memory records, CLI) and Model Manager done
(`@kia/models`, `kia models list|pull|remove`). Next: Phase 7 (coding agent
workflow) and semantic memory.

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

## Verified checks (this session, Linux, Bun 1.3.14)

- `bun install`: ok
- `bun run typecheck`: ok
- `bun run lint`: ok
- `bun test`: 130 passed, 0 failed (8 files)
- `bun run build`: 8 packages built
- CLI manual runs in a temp `KIA_HOME`: `version`, `help`, `doctor`, `sessions`,
  `backup`, bad `restore` (rejected), `restore` usage.

## Known bugs and gaps

- No real Ollama server was available to test `kia chat` and `kia ask` end to
  end.
- No Brand Book PDF or logo files were in the ZIP. Design tokens and desktop
  UI are blocked on those assets.
- Tauri desktop build needs Rust and cannot be verified in this Linux
  environment.
- CI workflow has not run on GitHub (no remote in this sandbox).

## Pending decisions

1. Phase 5 (desktop) is blocked on Brand Book assets and Rust. In the meantime
   the CLI is the user-facing app.
2. Semantic memory: choose a local embedding model and an optional interface.
   Keyword memory works now.
3. OS sandbox for `run_command`: macOS `sandbox-exec` profile is one option.

## Publishing rule

After every change, commit the content of the `Kia.AI/` folder as the root of
the repository and push it to `main` at
`https://github.com/kia-mlz/Kia.AI.git`. Run `bun run check` before the push.
Never commit `node_modules`, `dist`, databases, or `.env` files.

## Next actions

1. Phase 7: coding agent workflow — diff preview and change approval, test
   command detection, git branch and commit help on top of the existing tools.
2. Automatic memory extraction from conversations (user-controlled).
3. Model load/unload control and real usage measurement after load.
