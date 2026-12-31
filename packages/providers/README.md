# @kia/providers

Provider-independent model interface, a local Ollama adapter, and a deterministic
fake provider for tests.

## API

```ts
import { OllamaProvider } from "@kia/providers";

const provider = new OllamaProvider({ baseUrl: "http://127.0.0.1:11434" });
const models = await provider.listModels();
for await (const event of provider.stream({ model: "qwen2.5-coder:7b", messages })) {
  if (event.type === "text") process.stdout.write(event.delta);
}
```

Every provider implements `ModelProvider`:

| Method                     | Purpose                                      |
| -------------------------- | -------------------------------------------- |
| `chat(request)`            | One-shot answer as a `ChatMessage`           |
| `stream(request)`          | Events: `text`, `tool_call`, `done`, `error` |
| `listModels(signal?)`      | Available models with capability flags       |
| `health(signal?)`          | Reachability check                           |
| `estimateTokens(messages)` | Rough context-size estimate                  |

Failures are `ProviderError` values with a stable `code`, a user message, a
`retryable` flag, and a `recovery` hint. Adapters never throw for expected
failures such as a stopped server, a missing model, or a timeout.

## Ollama

| Option      | Default                  | Use                         |
| ----------- | ------------------------ | --------------------------- |
| `baseUrl`   | `http://127.0.0.1:11434` | Address of the local server |
| `timeoutMs` | `120000`                 | Per-request timeout         |
| `fetch`     | `globalThis.fetch`       | Injected by tests           |

Model capability flags come from Ollama `/api/show` (`capabilities`) and
`model_info` context length. They do not come from the model name.

## FakeProvider

```ts
import { FakeProvider } from "@kia/providers";

const provider = new FakeProvider([
  { text: "Hello." },
  { toolCalls: [{ id: "1", name: "read_file", arguments: { path: "a.txt" } }] },
  { text: "Done." },
]);
```

The fake provider needs no server and no network. It is for tests only.

## Test

```bash
bun test packages/providers
```
