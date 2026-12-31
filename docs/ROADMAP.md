# Roadmap

Each phase ends with a report in `docs/phases/` and must meet its acceptance
criteria before the next phase starts.

| Phase | Scope                                                                                               | Acceptance criteria                                                 | Status                                                                   |
| ----- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 0     | Repository audit and plan                                                                           | Baseline document with audit, hardware check, and plan              | Done — see `PHASE-0-AUDIT.md`                                            |
| 1     | Foundation: monorepo, TypeScript, Bun, tests, lint, CI, license, docs                               | Clean install; typecheck, lint, test, and build pass                | Done — see `phases/PHASE-1.md`                                           |
| 2     | Inference: `ModelProvider`, Ollama, model discovery, streaming, errors                              | A local model answers a prompt without a paid API                   | Done — see `phases/PHASE-2.md` (real Ollama not tested here)             |
| 3     | Agent runtime: loop, tool calls, limits, cancellation, `FakeProvider`                               | A model completes a verified multi-step tool workflow               | Done — see `phases/PHASE-3.md`                                           |
| 4     | Tools and permissions: file, search, shell, permission engine, audit, workspace boundary            | Allowed actions work; denied actions are blocked and logged         | Done — see `phases/PHASE-4.md`                                           |
| 5     | Desktop app: layout, conversations, streaming, model selector, tool activity, settings              | The app works end to end with a local model                         | Planned                                                                  |
| 6     | Memory and persistence: SQLite, history, project and user memory, recall, session recovery          | Data survives a restart and relevant memory is recalled             | Done — see `phases/PHASE-6.md` (keyword recall; semantic recall planned) |
| 7     | Coding agent: project analysis, edits, diff preview, git, tests, review                             | Kia.AI can inspect and safely change a real project                 | Planned                                                                  |
| 8     | Skills, MCP, hooks, plugin discovery and permissions                                                | A new capability is added through a controlled interface            | Planned                                                                  |
| 9     | Multimodal: image understanding and generation, image edit, audio and video interfaces, media queue | Each modality works alone and reports clear errors when unavailable | Planned                                                                  |
| 10    | Evolution: trajectories, skill and prompt proposals, checks, rollback, human approval               | A cycle can propose, test, report, and apply an approved change     | Planned                                                                  |
| 11    | Advanced agents: planner, reviewer, researcher, orchestration                                       | Agents work together inside their permission and step limits        | Planned                                                                  |
| 12    | Release: install packages, macOS distribution, docs, versioning, clean install test                 | A new user can install and run Kia.AI from the docs                 | Planned                                                                  |
