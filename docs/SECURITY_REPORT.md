# Security Report

Date: 2026-12-31

## Scope

Phase 2 to Phase 4 code: provider adapter, agent runtime, permission engine,
tools, audit logs.

## Controls implemented and tested

| Risk                                 | Control                                                                               | Test                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Path traversal                       | `resolveWorkspacePath` rejects `..`, outside absolute paths, null bytes               | permissions, tools                                         |
| Symlink escape                       | Real-path check of nearest existing ancestor                                          | permissions, tools                                         |
| Secret exposure through tools        | Secret-file pattern deny in every mode                                                | permissions, tools                                         |
| Secret exposure through search       | `search_content` skips secret files                                                   | tools                                                      |
| Secret exposure in logs              | Audit stores capped path or command preview only; no file contents                    | tools                                                      |
| Dangerous shell commands             | Deny list and mode rules                                                              | permissions, tools                                         |
| Shell hang or leak                   | Timeout kills the child; abort kills the child; output capped                         | tools                                                      |
| Infinite agent loop                  | Step, tool-call, time, and retry limits                                               | agent-runtime                                              |
| Prompt injection through tool output | Tool output is wrapped as `<tool_result>` and labelled untrusted in the system prompt | design; model behavior not measurable without a real model |
| Unknown tool injection               | Tool names must match the registry                                                    | agent-runtime                                              |
| Argument injection                   | Schema validation before any execution                                                | tools                                                      |
| Unauthorized bypass through approval | Dangerous commands stay denied even with `approved: true`                             | tools                                                      |

## Storage and CLI controls (Phase 6)

| Risk                                   | Control                                                                                                                                                           | Test                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Corrupt or wrong backup on restore     | `restoreDatabase` runs `PRAGMA integrity_check` and a schema-version check before it changes anything                                                             | storage                                     |
| Lost data after a bad restore          | The replaced database is copied to `<db>.pre-restore-<stamp>` before the atomic replace                                                                           | storage                                     |
| Newer database opened by older code    | `migrate()` refuses a schema newer than the build                                                                                                                 | storage                                     |
| Half-applied migration                 | Each migration runs in one transaction and rolls back on error                                                                                                    | storage                                     |
| Silent tool approval without a console | A missing or non-interactive console denies `ask` decisions                                                                                                       | by design; `deny` gate covered in CLI tests |
| Secret leakage into stored history     | Memory and conversation records store only what the caller passes; secret files are never readable by tools, so their contents cannot reach storage through tools | tools, storage                              |

Backup files and the SQLite database are created under `~/.kia` with the
user's default permissions. The audit log rows store capped path or command
previews only. `run_command` exposure is unchanged from Phase 4.

## Residual risks and limitations

1. `run_command` runs through `sh -c`. The deny list is a pattern list and can
   be bypassed by commands that build a forbidden string at runtime, for
   example `s$(echo udo) ls`. There is no OS-level sandbox yet. Auto-Edit asks
   for approval for shell operators; Full-Auto does not. Treat Full-Auto as
   "no prompts inside the workspace", not as a security boundary.
2. Child processes inherit the user's HOME. A command allowed in Full-Auto can
   still touch files outside the workspace through that process. File tools
   are bounded; the shell is not. OS isolation (sandbox-exec on macOS, or a
   container) is remaining work.
3. `write_file` creates parent folders inside the workspace. Writes cannot
   leave the workspace, but a write can replace an existing file inside it
   without a backup. Overwrite protection and checkpoints come with storage.
4. Dependency audit (`bun audit`) was not run in this environment.
5. No secrets are stored in code or config. API key storage in macOS Keychain
   is not implemented because no cloud provider is used in the MVP.
