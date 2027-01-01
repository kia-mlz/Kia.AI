# Project State

Updated: 2027-01-01

## Current phase

Phase 7 done (`@kia/coding`: diff preview, approved file changes, project test
detection and runs, git branch and commit help; CLI `kia tests` and `kia git`).
Next: semantic memory and memory extraction.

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

## Verified checks (macOS Apple Silicon, Bun 1.5.0)

- `bun install`: ok
- `bun run typecheck`: ok
- `bun run lint`: ok
- `bun test`: 161 passed, 0 failed (10 files)
- `bun run build`: 9 packages built
- CLI manual runs: earlier checks in a temp `KIA_HOME` (`version`, `help`,
  `doctor`, `sessions`, `backup`, bad `restore` rejected, `restore` usage);
  Phase 7 manual runs: `kia tests`, `kia tests lint --run --yes`, and
  `kia git status|suggest|branch|commit -m` in a temp repository.

Compatibility note: `Not tested` below still applies to real model runs.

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
4. GitHub mirror: the destination is not defined yet; ask the user.

## Publishing rule

After every change, commit the content of the `Kia.AI/` folder as the root of
the repository and push it to `main` at
`https://github.com/kia-mlz/Kia.AI.git`. Run `bun run check` before the push.
Never commit `node_modules`, `dist`, databases, or `.env` files.

## Next actions

1. Automatic memory extraction from conversations (user-controlled).
2. Semantic memory search with a local embedding model (optional).
3. Model load/unload control and real usage measurement after load.
4. Define the GitHub mirror destination with the user.
