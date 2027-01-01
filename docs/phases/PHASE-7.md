# Phase 7 — Coding Workflow

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## Objectives

Practical coding workflow on top of the Phase 4 tools: diff previews and
approved file changes, project test detection and execution, and git branch
and commit help.

## Implemented (`@kia/coding`)

### Diff preview and change approval

- `diffLines()`: line diff with an LCS table. Very large pairs fall back to
  delete-all/insert-all.
- `unifiedDiff()`: standard unified diff with 3 context lines, `---`/`+++`
  headers, hunk headers, and addition/deletion counts. `kind` is `create`,
  `modify`, or `unchanged`.
- `truncateDiff()`: caps the diff for terminal output.
- `proposeChanges(workspace, requests)`: checks every path (workspace
  boundary, secret files, size), applies edits in memory, and returns the
  preview plus the SHA-256 hash of the before and after text. All-or-nothing.
  Nothing is written.
- `applyChanges(workspace, changes, { approved })`:
  - Needs `approved: true` (`approval_required` otherwise).
  - Checks every file again before writing. If a file changed after the
    preview, or a planned new file appeared, it returns `conflict` and writes
    nothing. User edits are never overwritten silently.
  - Applies all files only after every check passes.
- `previewFromToolCall(workspace, call)`: builds the preview for a model
  `write_file` or `edit_file` call. The CLI chat approval prompt now shows the
  real diff before asking `Allow? [y/N]`.

### Tests

- `detectTestCommands(workspace)`: reads `package.json` scripts in a fixed
  order (`test`, `typecheck`, `lint`, `build`, `check`) using the declared
  package manager (bun, npm, pnpm, yarn), falls back to `bun test` for a bun
  project without a test script, and detects `cargo test` and `pytest`.
- `runTestCommand()`: runs one command through the existing process runner
  (timeout, kill, output cap), returns exit code, duration, output, and a
  parsed summary (bun, vitest, jest, pytest formats).
- `requestTestRun()`: applies the permission engine to the detected command.
  `bun run test` is allowed in Auto-Edit; other commands ask; Suggest denies.
- `runTestsTool`: agent tool `run_tests` registered in the CLI chat so the
  model can run project tests through the normal permission gate and audit
  log.

### Git help

- `GitWorkspace`: `status` (porcelain parsed), `currentBranch`, `branches`,
  `createBranch`, `switchBranch`, `commit`. All calls run `git` directly with
  a fixed argument list. No push, reset, or force option exists.
- Branch names are validated with clear rules. A duplicate branch is refused.
- `commit` refuses an empty message, an empty change set, and secret files in
  the change set. It returns the short hash and the committed file list.
- `suggestCommitMessage(entries)`: deterministic message suggestion from the
  changed files (docs, test, ci, feat, update, chore) with counts and paths.
  The user can edit or replace it.

### CLI

- `kia tests [name]`: lists detected commands.
- `kia tests [name] --run [--yes] [--timeout ms]`: runs one command through the
  permission mode. Without a terminal it needs `--yes`. Prints pass/fail
  counts and output.
- `kia git status | suggest | branch [name] | switch <name> | commit -m <msg>`.
  Commit prints a suggestion when no message is given. It never pushes.

## Tests

- `bun test packages/coding`: 31 tests passed in 2 files (diff ops, new file
  and modify diffs with hunk headers, unchanged files, truncation; propose
  errors for traversal, secret files, missing file, non-unique edit;
  all-or-nothing propose; approval required; conflict detection keeps user
  edits; conflict in one file stops all writes; tool-call preview; test
  detection for bun/npm/vitest fallback/cargo/pytest; summary parsing for bun,
  vitest, jest, pytest; real passing and failing `bun test` runs in a temp
  project; ask/suggest/no_tests outcomes; timeout; `run_tests` tool through
  `ToolRegistry`; branch name rules; commit message scopes; branch create,
  switch, duplicate, invalid; real commit and clean tree; secret file refused;
  not a git repo).
- Manual CLI checks on macOS: `kia tests` listed the project commands;
  `kia tests lint --run --yes` ran `bun run lint` and passed; `kia git status`,
  `suggest`, `commit -m`, `branch`, and `branch` list worked in a temp
  repository.
- Not tested: an interactive chat approval prompt with diff preview against a
  real model (no Ollama here). The preview function is covered by tests.

## Known limitations

- Diffs are line based only. Binary files are refused by the text tools.
- `applyChanges` is a library API. The chat flow still uses the Phase 4 tool
  approval with a preview; the model's tool call writes directly after
  approval (with the same conflict protection as the tools provide, not the
  hash check).
- `run_tests` runs one command at a time. No watch mode, coverage, or test
  generation.
- Git tools do not push, rebase, merge, or resolve conflicts.
