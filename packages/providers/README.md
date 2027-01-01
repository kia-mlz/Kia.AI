# @kia/providers

Provider-independent model interface, a cloud API adapter for the Kia.AI
gateway, and a deterministic fake provider for tests.

## API

```ts
import { CloudProvider } from "@kia/providers";

const provider = new CloudProvider({
  baseUrl: "https://api.kia.ai",
  apiKey: process.env.KIA_CLOUD_API_KEY,
});
const models = await provider.listModels();
for await (const event of provider.stream({ model: "kia-chat", messages })) {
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
failures such as an unreachable service, a missing model, or a timeout.

## CloudProvider (contract `v1`)

| Option      | Default            | Use                                                 |
| ----------- | ------------------ | --------------------------------------------------- |
| `baseUrl`   | required           | Kia.AI cloud API gateway, e.g. `https://api.kia.ai` |
| `apiKey`    | none               | Bearer token, sent only in `Authorization`          |
| `timeoutMs` | `120000`           | Per-request timeout                                 |
| `fetch`     | `globalThis.fetch` | Injected by tests                                   |

Endpoints: `GET /v1/health`, `GET /v1/models`, `POST /v1/chat/stream` (SSE),
`POST /v1/embeddings`. Error codes include `unauthorized` (401/403),
`quota_exceeded` (402), `model_not_found` (404), `rate_limited` (429),
`invalid_request` (400/422), `provider_unavailable` (5xx, network), `timeout`,
and `cancelled`.

`CloudProvider` also implements `EmbeddingProvider` (`embed()`), which batches
input and checks vector count and dimensions. Ollama is not supported.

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
