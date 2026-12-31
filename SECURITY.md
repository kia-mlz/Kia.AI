# Security Policy

## Reporting a vulnerability

Do not open a public issue for a security problem. Use the GitHub private
vulnerability reporting form on this repository, or contact the maintainer
directly through the GitHub profile [@kia-mlz](https://github.com/kia-mlz).

Include a description, the steps to reproduce, and the affected version. You
will get a reply as soon as possible. Please give time for a fix before you
disclose the issue in public.

## Security model (planned)

Kia.AI runs on the user's computer. It can read and write files and run
commands. The security model is built around these rules:

- **Permissions.** Every write, execute, and generate action is checked against
  the active permission mode. Risky actions need explicit approval.
- **Workspace boundary.** File tools resolve paths and reject paths outside the
  workspace unless the user approves them.
- **Shell control.** Commands are checked against a deny list, dangerous pattern
  detection, and an allow list. An allow list alone is not a sandbox.
- **Quotas.** Media jobs have per-session limits on count, duration, and size.
- **Audit.** Every tool call and media job is written to a local SQLite audit log.
- **Protected components.** The evolution engine cannot change the permission
  system, audit log, or sandbox rules without human approval.
- **Untrusted input.** File content, web pages, tool output, model output, and
  plugins are treated as data, not as instructions.

## Supported versions

Only the latest release receives security fixes.
