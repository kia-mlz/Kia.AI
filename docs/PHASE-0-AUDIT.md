# Phase 0 — Repository Audit and Technical Plan

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## 1. Repository audit

Checked with `git ls-remote`, the GitHub REST API, and a test clone.

| Item                                        | Result                                                                        |
| ------------------------------------------- | ----------------------------------------------------------------------------- |
| Repository                                  | `kia-mlz/Kia.AI`, public, not archived                                        |
| Default branch                              | `main`                                                                        |
| Created                                     | 2026-12-31T07:47:46Z                                                          |
| Commits                                     | None. The repository is empty (`git ls-remote` returns no refs, size 0)       |
| Files                                       | None. No README, no LICENSE, no CI                                            |
| Language / description / license on GitHub  | Not set                                                                       |
| Local folder `/Users/kiamlz/Desktop/Kia.AI` | Not a git repository; empty except `.freebuff/`                               |
| Git identity                                | `user.name` and `user.email` are set. No `gh` CLI. Push access was not tested |

**Conclusion:** Kia.AI is a greenfield project. There is no existing code to
preserve. This plan is the baseline.

## 2. Existing architecture assessment

No architecture exists yet. This is good: no legacy constraints. The design
below comes from the project requirements.

## 3. Critical defects

No code defects exist. The empty repository had these gaps:

| Gap                                             | Fix                                                         |
| ----------------------------------------------- | ----------------------------------------------------------- |
| No license file (Apache-2.0 required)           | Added `LICENSE` in Phase 1                                  |
| No README or docs                               | Added in Phase 1                                            |
| No CI, tests, or lint                           | Added in Phase 1                                            |
| GitHub repo has no description or license badge | Manual step: set in GitHub settings                         |
| No `gh` CLI and push access not confirmed       | A `git push` needs the user's credentials. It was not tried |

## 4. Environment and hardware compatibility

Measured on the development machine:

| Item                      | Value                                            |
| ------------------------- | ------------------------------------------------ |
| Machine                   | MacBook Pro `Mac15,6`, Apple M3 Pro, arm64       |
| macOS                     | 27.2.1 (build 26B131)                            |
| Memory reported by system | 19,327,352,832 bytes (~18 GiB)                   |
| Disk free                 | ~352 GiB                                         |
| Bun                       | 1.4.2                                            |
| Node                      | 26.15.1                                          |
| Git                       | 2.54.0 (Apple Git-157)                           |
| Ollama                    | Not installed                                    |
| Rust / Cargo              | Not installed (a Tauri desktop build needs them) |

Memory is shared between CPU and GPU (unified memory). The model must leave
room for macOS, the app, and the context cache.

Compatibility estimates. These are starting points, not guarantees. The model
manager must measure real requirements before it loads a model.

| Workload                                | Fit on this machine | Notes                                                                                      |
| --------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------ |
| Text and code, 7B–14B, 4-bit quantized  | Good                | About 5–10 GB of memory. Leaves room for context.                                          |
| Text and code, 24B+                     | Tight or no         | Use only with small context and no other model loaded.                                     |
| Summaries and embeddings                | Good                | Small dedicated models.                                                                    |
| Image generation, SDXL / FLUX quantized | Possible, slow      | GPU-bound. Must be optional and cancellable.                                               |
| Video generation                        | Not practical       | Needs more memory than this machine has. The adapter must report a clear capability error. |
| Audio transcription                     | Good                | Small Whisper-class models.                                                                |
| Vision                                  | Possible            | A small vision model, or an API-free local server.                                         |

## 5. Recommended technical architecture

Start with the stack from the project brief. Do not change it without a written
justification.

- **Language:** TypeScript, strict mode. **Runtime:** Bun.
- **Monorepo:** Bun workspaces. Each package has one responsibility and a
  documented public interface.
- **Dependencies point one way:** `shared` → `providers`, `tools`, `permissions`,
  `storage`, `media`, `memory` → `agent-runtime` → `apps/*`. The core never
  imports a UI, a provider, or a media backend.
- **Interfaces:** `ModelProvider` (chat, stream, tool calls, token estimate,
  health) and `MediaBackend` (image, video, audio, capabilities, health).
- **Tests without models:** `FakeProvider` and `FakeMediaBackend` make every
  layer testable with `bun test`.
- **Storage:** SQLite through `bun:sqlite`. Migrations are versioned.
- **Desktop:** Tauri + React is the target. Bun stays the backend runtime. This
  needs Rust. If the Tauri/Bun integration causes operational problems, write a
  short decision note before an alternative is chosen.
- **Desktop vs TUI:** The earlier product brief names a terminal UI (React + Ink)
  and the newer brief names a desktop app (Tauri). Plan: build the CLI and agent
  runtime first. Keep the runtime UI-independent. The desktop app becomes the
  main interface in Phase 5 of the new plan.

## 6. MVP scope

The MVP is a useful coding agent on local models:

1. Chat with a local model through Ollama, with streaming.
2. Tools: read, list, search, write, edit, and run a command.
3. Permission modes, workspace boundary, and an audit log.
4. SQLite sessions, checkpoints, and resume.
5. Context compaction and project memory.
6. A desktop interface that uses all of the above.
7. Optional image generation behind `MediaBackend`, with a fake backend for
   tests and clear errors when no backend is available.

Not in the MVP: video generation on this hardware, multi-agent orchestration,
code evolution without approval, weight fine-tuning, and any paid or mandatory
cloud service.

## 7. Phased implementation plan

The plan follows the 13 phases in the project brief (Phase 0 to Phase 12).
Each phase has acceptance criteria in [ROADMAP.md](ROADMAP.md). A phase is
complete only when its acceptance criteria are verified. Each phase report is
written in `docs/phases/`.

## 8. Initial file and dependency plan

```text
Kia.AI/
├── package.json, tsconfig*.json, biome.json, .gitignore
├── LICENSE, README.md, CONTRIBUTING.md, SECURITY.md, CODE_OF_CONDUCT.md, CHANGELOG.md
├── .github/workflows/ci.yml
├── docs/  (ARCHITECTURE.md, ROADMAP.md, DEVELOPMENT.md, PHASE-0-AUDIT.md, phases/)
└── packages/
    ├── shared/        Phase 1: paths, Result, errors
    ├── providers/     Phase 2: ModelProvider, Ollama, OpenAI-compatible, Fake
    ├── agent-runtime/ Phase 3: loop, state, limits, cancellation
    ├── tools/         Phase 4: file, search, shell, git
    ├── permissions/   Phase 4: modes, rules, audit
    ├── storage/       Phase 6: SQLite, migrations, sessions, memory
    ├── memory/        Phase 6: recall, conflict handling
    ├── media/         Phase 9: MediaBackend, queue, adapters
    ├── evolution/     Phase 10: trajectories, verification, proposals
    ├── skills/        Phase 8: skill loading and versioning
    ├── mcp/           Phase 8: MCP client
    └── testing/       Fake providers and fixtures
└── apps/
    ├── cli/           Phase 1 later: command line
    └── desktop/       Phase 5: Tauri + React
```

Runtime dependencies for Phase 1: none. Development dependencies: `typescript`,
`@types/bun`, `@biomejs/biome`. Each package is added when its phase starts.
