# Task Tracker

Updated: 2026-12-31

## Done

- [x] Phase 1 foundation and docs
- [x] `.github/workflows/ci.yml` (was claimed in Phase 1 report, absent from the archive)
- [x] `@kia/providers`: interface, errors, `FakeProvider`, `OllamaProvider`
- [x] `@kia/agent-runtime`: state machine, loop, limits, retries, cancellation, permission gate
- [x] `@kia/permissions`: modes, workspace boundary, command policy, audit logs
- [x] `@kia/tools`: 11 tools and `ToolRegistry`
- [x] `@kia/storage`: SQLite, migrations, settings, projects, sessions, messages, memory, audit sink, tool calls, checkpoints, app events, backup/restore
- [x] `apps/cli`: `chat`, `ask`, `models`, `sessions`, `backup`, `restore`, `doctor`, `ChatRunner`
- [x] Tests for all of the above; typecheck, lint, test, build pass

## Next

- [x] Model Manager — compatibility report against detected memory, explicit pull with user consent, removal
- [ ] Phase 7: coding agent workflow — diff preview, change approval, test detection, commit help
- [ ] Memory extraction from conversations with user controls
- [ ] Phase 5: KiaDot design tokens and desktop app (blocked on Brand Book assets and Rust)

## Blocked

- Brand tokens and UI: need original Brand Book PDF and logo files.
- macOS packaging and signing: need macOS, Rust, and Apple Developer resources for notarization.
