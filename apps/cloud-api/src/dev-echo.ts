import {
  type ChatMessage,
  type ChatRequest,
  type EmbeddingProvider,
  type EmbedRequest,
  estimateTokens,
  FakeProvider,
  type ModelInfo,
  type ModelProvider,
  type ProviderError,
  type ProviderHealth,
  type StreamEvent,
} from "@kia/providers";
import { err, ok, type Result } from "@kia/shared";

const MODELS: ModelInfo[] = [
  {
    id: "dev-echo-chat",
    provider: "dev-echo",
    contextWindow: 4096,
    supportsTools: false,
    supportsVision: false,
    supportsEmbedding: false,
    supportsStreaming: true,
  },
  {
    id: "dev-echo-embed",
    provider: "dev-echo",
    contextWindow: 512,
    supportsTools: false,
    supportsVision: false,
    supportsEmbedding: true,
    supportsStreaming: false,
  },
];

/**
 * Development-only backend for the gateway. It returns an echo of the last
 * user message and hashed embedding vectors. **No model runs here.** Every
 * answer starts with a fixed marker so a test result can never look like a
 * real model answer.
 */
export class DevEchoProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "dev-echo";
  private readonly vectors = new FakeProvider();

  async chat(request: ChatRequest): Promise<Result<ChatMessage, ProviderError>> {
    let message: ChatMessage = { role: "assistant", content: "" };
    for await (const event of this.stream(request)) {
      if (event.type === "error") return err(event.error);
      if (event.type === "text") message = { ...message, content: message.content + event.delta };
    }
    return ok(message);
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const last = [...request.messages].reverse().find((message) => message.role === "user");
    const said = (last?.content ?? "").slice(0, 200);
    const text = `[dev-echo] No model is running on this gateway. You said: ${said}`;
    for (let i = 0; i < text.length; i += 12) {
      yield { type: "text", delta: text.slice(i, i + 12) };
    }
    yield {
      type: "done",
      finishReason: "stop",
      usage: {
        promptTokens: estimateTokens(request.messages),
        completionTokens: Math.ceil(text.length / 4),
      },
    };
  }

  async listModels(): Promise<Result<ModelInfo[], ProviderError>> {
    return ok(MODELS);
  }

  async health(): Promise<Result<ProviderHealth, ProviderError>> {
    return ok({ ok: true, version: "dev-echo" });
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  async embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>> {
    return this.vectors.embed(request);
  }
}
