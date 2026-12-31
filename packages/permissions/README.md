# @kia/permissions

Permission modes, workspace boundary checks, a shell command policy, and the
audit log.

## Modes

| Mode        | Read  | Write                  | Command                                       |
| ----------- | ----- | ---------------------- | --------------------------------------------- |
| `suggest`   | allow | deny (propose only)    | deny (propose only)                           |
| `ask`       | allow | ask                    | ask                                           |
| `auto-edit` | allow | allow inside workspace | allowlisted read-only commands; others ask    |
| `full-auto` | allow | allow inside workspace | allow unless the deny list blocks the command |

Full-Auto is not unrestricted access. Every mode keeps the workspace boundary,
the secret-file rule, the dangerous-command deny list, timeouts, and the
audit log.

## Rules that apply in every mode

- Paths must stay inside the workspace. Symlinks that escape are rejected.
- `.env`, private keys, credentials, `.ssh`, `.gnupg`, `.aws`, `.kube` are
  denied for read and write. `.env.example` is allowed.
- Dangerous commands are denied: `sudo`, disk formatting, root or home
  recursive delete, download piped to a shell, force push, and more. See
  `command.ts`.

The deny list is not a sandbox. It stops clear mistakes and common attacks.
The workspace boundary, timeouts, and OS process limits are the real control.

## Audit

`InMemoryAuditLog` (tests) and `JsonlAuditLog` (file, mode 0600) record each
decision and outcome with a capped target preview. Secret file contents are
never stored.

## Test

```bash
bun test packages/permissions
```
