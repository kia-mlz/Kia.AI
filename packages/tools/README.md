# @kia/tools

Workspace tools for Kia.AI. `ToolRegistry` implements the runtime's
`ToolInvoker` contract and connects each tool to the permission engine, the
audit log, timeouts, and output limits.

## Tools

| Tool              | Action  | Purpose                                                     |
| ----------------- | ------- | ----------------------------------------------------------- |
| `read_file`       | read    | Numbered lines, with offset and limit                       |
| `write_file`      | write   | Create or overwrite a file, create parent folders           |
| `edit_file`       | write   | Exact text replacement; must be unique unless `replace_all` |
| `list_directory`  | read    | List a directory inside the workspace                       |
| `search_files`    | read    | Glob match on workspace file names                          |
| `search_content`  | read    | Literal or regex search inside workspace files              |
| `run_command`     | execute | Shell command with deny list, timeout, output cap           |
| `inspect_project` | read    | Package scripts, top-level tree, file statistics            |
| `git_status`      | read    | `git status --short --branch`                               |
| `git_diff`        | read    | `git diff`, optional `--staged` and path                    |
| `git_log`         | read    | `git log --oneline`                                         |

## Usage

```ts
import { ToolRegistry } from "@kia/tools";
import { InMemoryAuditLog } from "@kia/permissions";

const audit = new InMemoryAuditLog();
const registry = new ToolRegistry({ workspace: "/path/to/project", mode: "ask", audit });
registry.setMode("auto-edit");

const specs = registry.specs(); // pass to the model
const outcome = await registry.execute({
  call: { id: "1", name: "read_file", arguments: { path: "README.md" } },
  approved: false,
  signal: new AbortController().signal,
});
```

## Guarantees

- Every path is resolved against the workspace. Traversal, absolute paths
  outside, and symlinks that escape are rejected before the tool runs.
- Every call writes one audit record with a capped target. File contents and
  secrets are never stored in the audit log.
- `run_command` runs through `sh -c`, so the deny list and permission mode are
  policy, not a sandbox. Timeouts kill the child. Output is capped.
- Git tools call `git` directly with a fixed argument list, without a shell.
- Child processes get a minimal environment, not the full parent environment.
- Binary files, files over 1 MB, and secret files are not read.

## Test

```bash
bun test packages/tools
```
