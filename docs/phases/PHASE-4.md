# Phase 4 — Tools and Security

Date: 2026-12-31

## Objectives

Implement workspace tools, the permission engine, workspace boundary checks,
command policy, and the audit log, and connect them to the agent runtime.

## Implemented

### `@kia/permissions`

- Four modes: `suggest`, `ask`, `auto-edit`, `full-auto`. Full-Auto is limited:
  the workspace boundary, secret-file rule, and dangerous-command deny list
  apply in every mode.
- `resolveWorkspacePath`: rejects empty paths, null bytes, traversal, absolute
  paths outside the workspace, and symlinks that escape the real workspace.
- Secret-file protection: `.env*` (except `.env.example`), private keys,
  credentials, `.ssh`, `.gnupg`, `.aws`, `.kube`.
- `checkCommand`: dangerous-command deny list, auto-edit allowlist, shell
  operators need approval in auto-edit, empty or multi-line commands denied.
- `InMemoryAuditLog` and `JsonlAuditLog` (mode 0600). Targets are single-line
  and capped at 200 characters.

### `@kia/tools`

- Tools: `read_file`, `write_file`, `edit_file`, `list_directory`,
  `search_files`, `search_content`, `run_command`, `inspect_project`,
  `git_status`, `git_diff`, `git_log`.
- `ToolRegistry` implements the runtime `ToolInvoker`: argument validation,
  permission plan, engine decision, approval flow, per-tool timeout with kill,
  output cap, audit record for every call.
- `run_command`: `sh -c` with a minimal environment, timeout, abort, output
  cap. Child is killed on timeout or cancellation.
- Git tools call `git` with a fixed argument list, no shell.
- Binary files and files over 1 MB are not read. `read_file` returns numbered
  lines with offset and limit. `edit_file` requires a unique exact match unless
  `replace_all` is set, and reports the new text for review.
- Search tools skip `node_modules`, `.git`, build folders, and secret files.

## Security review

- Threat model: model-generated tool calls are untrusted. So are file contents
  and command output; they go back to the model inside a `<tool_result>`
  element marked `status="ok|denied|error"`, and the system prompt tells the
  model not to follow instructions found inside tool output.
- Denied calls are returned to the model as denied results and audited.
- `run_command` uses a shell, so the deny list is policy, not a sandbox. The
  known bypasses are compound commands that construct a denied string at
  runtime (for example `s$(echo udo) ls`). Auto-Edit asks for approval on any
  shell operator. Real isolation needs an OS sandbox and is listed as
  remaining work.
- Audit targets are path or command previews. Test asserts that file contents
  never reach the audit log.
- `bun audit` was not run here (no network check was done for this phase).

## Tests

- `bun test packages/permissions`: 18 tests passed (mode matrix, secret files,
  dangerous and allowed commands, path traversal and symlink escape, symlink
  inside workspace, audit logs).
- `bun test packages/tools`: 32 tests passed (all 11 tools, approval flow,
  suggest denial, traversal and symlink denial, secret-file denial, timeout
  kill, output cap, cancellation, git on a real temporary repository, audit
  records, end-to-end runs with `AgentRuntime` + `FakeProvider`).
- Tests ran on Linux (Bun 1.3.14), not on macOS. Shell tool tests use `sh`.

## Known limitations

- The deny list is a pattern list. It is not a complete sandbox.
- `read_file` caps at 1 MB and 2000 lines per call. Large-file reading uses
  offset and limit.
- No diff viewer or change approval UI yet (Phase 5/7).
- No SQLite audit sink yet (Phase 6 adds it behind `AuditSink`).
