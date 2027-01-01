# Phase 8 — Skills, MCP, Hooks, and Plugins

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objectives

Add capabilities through controlled interfaces: skills (instruction text),
MCP servers (tools over stdio JSON-RPC), hooks (commands around tool calls),
and plugin discovery. Plugins are off until the user enables them, and every
MCP tool call goes through the existing permission engine and audit log.

## Implemented (`@kia/extensions`)

### Skills

- `parseSkill(text, path)`: Markdown file with front matter `name` (lowercase
  letters, numbers, `.`, `-`, `_`; max 64) and `description`, plus a non-empty
  body.
- `discoverSkills(dirs)`: reads `*.md` in each folder, skips missing folders,
  reports invalid files and duplicate names (first one wins).
- `skillsPrompt(skills, maxChars = 6000)`: system prompt block with skills.
  Bodies are included while they fit; after the limit only name and
  description are listed.
- Skill folders: `$KIA_HOME/skills/*.md` and `<workspace>/.kia/skills/*.md`
  (always loaded; they are text, not code), plus `skills/*.md` of each
  enabled plugin.

### Plugins

- A plugin is a folder with `plugin.json`:
  `{ name, version?, description?, mcp?: { <server>: { command, args?, env? } },
  hooks?: [ { event: "pre_tool_use", command, args?, timeoutMs? } ] }`.
- `parsePluginManifest` validates every field and gives a clear message for a
  bad name, bad server config, bad hook event, or bad timeout.
- `discoverPlugins(dirs)`: reads `$KIA_HOME/plugins/*` and
  `<workspace>/.kia/plugins/*`. A folder without `plugin.json` is skipped;
  invalid JSON, an invalid manifest, or a duplicate name is reported and
  skipped without stopping the others.
- Permission: plugins are **disabled by default**. The enabled list lives in
  the `plugins.enabled` setting (`getEnabledPlugins`, `setPluginEnabled`,
  `isPluginEnabled`). A disabled plugin contributes no skills, no MCP servers,
  and no hooks.
- `loadExtensions({home, workspace, settings})` merges user/workspace skills
  with the contributions of enabled plugins, in a deterministic order, and
  reports errors.

### Hooks

- `runPreToolUseHooks(hooks, {tool, args, workspace, signal})` runs `sh`-free
  commands (fixed argument list) with the minimal child environment plus:
  `KIA_HOOK_EVENT`, `KIA_TOOL_NAME`, `KIA_TOOL_ARGS` (JSON, capped), and
  `KIA_WORKSPACE`.
- Exit code 0 allows and continues. Exit code 2 denies; the first line of
  stderr (or stdout) becomes the reason. Any other exit code, timeout, spawn
  failure, or cancellation denies (safe by default).
- `runProcess` now accepts extra `env` variables (still merged with the
  minimal safe environment).
- The CLI runs hooks inside the permission gate, before the approval prompt:
  a denied hook prints `[hook denied] <tool>: <reason>` and the tool does not
  run. Hooks run only when a tool call actually needs a decision (an `ask`
  decision), not on auto-allowed calls.

### MCP

- `McpSession`: minimal stdio JSON-RPC client. `initialize`, `tools/list`,
  `tools/call`; newline-delimited JSON; per-request timeout; stdout reader;
  pending requests fail clearly when the server exits; `close()` kills the
  process.
- `discoverMcpTools(servers, {cwd, timeoutMs})` starts each enabled server
  once, reads its tool list, and wraps each tool as a `KiaTool` named
  `mcp__<server>__<tool>` with `[MCP <server>]` in the description and the
  server's JSON schema. A broken server is reported and skipped.
- Each MCP tool runs as `execute` with the synthetic command text
  `mcp <server> <tool>`. The normal permission engine decides: Suggest denies,
  Ask and Auto-Edit ask for approval, Full-Auto allows. Every call is audited
  by `ToolRegistry` like any other tool. The server process is started for one
  call and stopped afterwards (stateless).
- MCP tool output is tool output: it goes back to the model as untrusted data.

### CLI

| Command                      | Purpose                                                  |
| ---------------------------- | -------------------------------------------------------- |
| `kia skills [list]`          | List available skills (user, workspace, enabled plugins) |
| `kia skills show <name>`     | Show one skill                                           |
| `kia plugins [list]`         | List discovered plugins with state and component counts  |
| `kia plugins enable <name>`  | Enable a plugin                                          |
| `kia plugins disable <name>` | Disable a plugin                                         |

- `kia chat` and `kia ask` load extensions at start: skills go into the system
  prompt, MCP tools into the tool registry, and `pre_tool_use` hooks into the
  permission gate. Load errors and MCP failures are printed as
  `[extensions] ...` lines and never stop the chat.

## Security review

- Plugins run no code until the user enables them and (for MCP/hooks) a tool
  call or approval triggers them.
- MCP servers and hooks run with the minimal child environment, a fixed
  argument list (no shell for hooks), timeouts, and output caps. MCP tools go
  through the permission engine and audit log.
- Hook decisions are fail-closed (only exit code 0 allows).
- Known limitation: an enabled plugin's MCP server process runs arbitrary
  code chosen by the plugin. Enable only plugins you trust. There is no OS
  sandbox (same as Phase 4).
- MCP protocol support is the minimum for tools: no resources, prompts,
  sampling, or server-initiated requests.

## Tests

- `bun test packages/extensions`: 13 tests: skill parsing, invalid skills,
  discovery with errors and duplicates, prompt cut; manifest validation cases,
  plugin discovery with broken JSON and duplicate names, enable/disable and
  contributions of enabled plugins only; hook allow (exit 0), deny (exit 2 with
  message), environment variables, failure and timeout; MCP tool discovery
  from a real stdio server script, call through `ToolRegistry` with permission
  (ask needs approval, approved works, tool error is an error result, suggest
  denies), and a broken server reported without stopping others.
- `bun test apps/cli`: 14 tests (1 new for `skills` and `plugins` arguments).
- Full suite: 208 passed, 0 failed in 13 files.
- Manual CLI runs on macOS in a temp `KIA_HOME` and workspace: `plugins` showed
  `demo` as disabled, `skills` listed only user and workspace skills, `plugins
  enable demo` then made the plugin skill appear, `skills show demo-skill`
  printed the body, missing skill/plugin gave exit 1, bad subcommand gave
  exit 2, `plugins disable demo` removed the plugin skill again.
- Not tested: chat/ask with a real model, an MCP server in a real model
  session, and hooks in an interactive approval prompt (Ollama is not
  installed here). Those paths use the same functions covered by tests.

## Known limitations

- One `pre_tool_use` hook event only. No `post_tool_use`, session, or prompt
  hooks.
- MCP: tools only; one process per call, no session reuse.
- Skills are injected into the system prompt up to 6000 characters; longer
  bodies are listed by name and description only.
- No plugin registry or automatic install. Plugins are folders the user adds.
