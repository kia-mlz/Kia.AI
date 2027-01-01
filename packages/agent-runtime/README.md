# @kia/agent-runtime

The agent loop. It depends on `@kia/providers` and `@kia/shared`, never on a UI,
a specific provider, or the tools package.

## Run one task

```ts
import { AgentRuntime } from "@kia/agent-runtime";
import { CloudProvider } from "@kia/providers";

const runtime = new AgentRuntime({
  provider: new CloudProvider({ baseUrl: "https://api.kia.ai", apiKey }),
  tools, // anything with specs() and execute()
  permissionGate: async (call, reason) => askUser(call, reason), // optional
});

const result = await runtime.run({ task: "Summarize README.md", model: "kia-chat" }, (event) => {
  if (event.type === "text") process.stdout.write(event.delta);
});
```

## States

`idle → planning → waiting_for_model → validating → executing_tool →
waiting_for_permission → recovering → completed | failed | cancelled`.

`ALLOWED_TRANSITIONS` lists every legal move. An illegal move throws
`InvalidStateTransitionError`.

## Limits

| Limit                | Default | Effect                                      |
| -------------------- | ------- | ------------------------------------------- |
| `maxSteps`           | 12      | Model round trips per run                   |
| `maxToolCalls`       | 24      | Tool calls per run                          |
| `maxRetries`         | 2       | Retries per model call on retryable error   |
| `maxDurationMs`      | 180000  | Wall-clock limit for the run                |
| `maxToolOutputChars` | 20000   | Tool output is cut before it enters context |

## Tool contract

`ToolInvoker.execute` gets `{ call, approved, signal }`. When a tool returns
`needs_permission`, the runtime moves to `waiting_for_permission`, asks the
`permissionGate`, and calls the tool again with `approved: true` only if the
gate allowed it. Without a gate, the call is denied.

Tool output is treated as untrusted data. It goes back to the model inside a
`<tool_result>` element with a status.

## Events

`state`, `text`, `tool_start`, `permission`, `tool_result`, `retry`, `done`.
Events never include file contents from tools beyond the capped result text.

## Test

```bash
bun test packages/agent-runtime
```
