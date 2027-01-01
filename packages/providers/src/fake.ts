import { ok, type Result } from "@kia/shared";
import { ProviderError } from "./errors.ts";
import {
  type ChatMessage,
  type ChatRequest,
  type EmbeddingProvider,
  type EmbedRequest,
  estimateTokens,
  type ModelInfo,
  type ModelProvider,
  type ProviderHealth,
  type StreamEvent,
  type ToolCall,
  type ToolSpec,
} from "./types.ts";

/** One scripted answer for `FakeProvider`. */
export type FakeAnswer =
  | { text: string; toolCalls?: undefined; fail?: undefined }
  | { text?: string; toolCalls: ToolCall[]; fail?: undefined }
  | { fail: ProviderError; text?: undefined; toolCalls?: undefined };

export interface FakeProviderOptions {
  /** Models reported by `listModels`. Defaults to one model named `fake-model`. */
  models?: ModelInfo[];
  /** When false, `health()` reports the provider as down. Defaults to true. */
  healthy?: boolean;
  /** Size of each streamed text chunk in characters. Defaults to 8. */
  chunkSize?: number;
  /** Delay between streamed chunks in milliseconds. Defaults to 0. */
  chunkDelayMs?: number;
  /**
   * Scripted `embed` answers, one vector list per call. When empty, a
   * deterministic hashed vector is used.
   */
  embeddings?: number[][][];
}

/**
 * A deterministic in-memory provider for tests. It replays scripted answers in
 * order and records every request. Its `id` is `fake` and its messages carry
 * no hidden marker, so tests must not treat it as a real model.
 */
export class FakeProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "fake";
  readonly requests: ChatRequest[] = [];
  readonly embedRequests: EmbedRequest[] = [];
  private readonly answers: FakeAnswer[];
  private readonly models: ModelInfo[];
  private readonly healthy: boolean;
  private readonly chunkSize: number;
  private readonly chunkDelayMs: number;
  private readonly embeddingAnswers: number[][][];

  constructor(answers: FakeAnswer[] = [], options: FakeProviderOptions = {}) {
    this.answers = [...answers];
    this.models = options.models ?? [
      {
        id: "fake-model",
        provider: "fake",
        contextWindow: 8192,
        supportsTools: true,
        supportsVision: false,
        supportsEmbedding: false,
        supportsStreaming: true,
      },
    ];
    this.healthy = options.healthy ?? true;
    this.chunkSize = Math.max(1, options.chunkSize ?? 8);
    this.chunkDelayMs = Math.max(0, options.chunkDelayMs ?? 0);
    this.embeddingAnswers = [...(options.embeddings ?? [])];
  }

  async chat(request: ChatRequest): Promise<Result<ChatMessage, ProviderError>> {
    const result = this.take(request);
    if (!result.ok) return result;
    return ok({
      role: "assistant",
      content: result.value.text ?? "",
      ...(result.value.toolCalls ? { toolCalls: result.value.toolCalls } : {}),
    });
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    this.requests.push(request);
    if (request.signal?.aborted) {
      yield {
        type: "error",
        error: new ProviderError({ code: "cancelled", message: "The request was cancelled." }),
      };
      return;
    }
    const next = this.answers.shift();
    if (!next) {
      yield {
        type: "error",
        error: new ProviderError({
          code: "bad_response",
          message: "FakeProvider has no scripted answer left.",
          detail: `requests recorded: ${this.requests.length}`,
        }),
      };
      return;
    }
    if (next.fail) {
      yield { type: "error", error: next.fail };
      return;
    }
    const text = next.text ?? "";
    for (let i = 0; i < text.length; i += this.chunkSize) {
      if (request.signal?.aborted) {
        yield { type: "done", finishReason: "cancelled" };
        return;
      }
      if (this.chunkDelayMs > 0) await Bun.sleep(this.chunkDelayMs);
      yield { type: "text", delta: text.slice(i, i + this.chunkSize) };
    }
    for (const call of next.toolCalls ?? []) {
      yield { type: "tool_call", call };
    }
    yield {
      type: "done",
      finishReason: next.toolCalls && next.toolCalls.length > 0 ? "tool_calls" : "stop",
    };
  }

  async embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>> {
    this.embedRequests.push(request);
    if (request.signal?.aborted) {
      return {
        ok: false,
        error: new ProviderError({ code: "cancelled", message: "The request was cancelled." }),
      };
    }
    if (!this.healthy) return this.down();
    const scripted = this.embeddingAnswers.shift();
    if (scripted) {
      if (scripted.length !== request.input.length) {
        return {
          ok: false,
          error: new ProviderError({
            code: "bad_response",
            message: "FakeProvider scripted embeddings do not match the input count.",
          }),
        };
      }
      return ok(scripted.map((vector) => [...vector]));
    }
    return ok(request.input.map((text) => fakeHashedVector(text)));
  }

  async listModels(): Promise<Result<ModelInfo[], ProviderError>> {
    if (!this.healthy) return this.down();
    return ok([...this.models]);
  }

  async health(): Promise<Result<ProviderHealth, ProviderError>> {
    if (!this.healthy) return this.down();
    return ok({ ok: true, version: "fake" });
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  /** Number of scripted answers not used yet. */
  get remaining(): number {
    return this.answers.length;
  }

  private down(): Result<never, ProviderError> {
    return {
      ok: false,
      error: new ProviderError({
        code: "provider_unavailable",
        message: "The fake provider is marked as down.",
      }),
    };
  }

  private take(request: ChatRequest): Result<FakeAnswer, ProviderError> {
    this.requests.push(request);
    if (request.signal?.aborted) {
      return {
        ok: false,
        error: new ProviderError({ code: "cancelled", message: "The request was cancelled." }),
      };
    }
    const next = this.answers.shift();
    if (!next) {
      return {
        ok: false,
        error: new ProviderError({
          code: "bad_response",
          message: "FakeProvider has no scripted answer left.",
          detail: `requests recorded: ${this.requests.length}`,
        }),
      };
    }
    if (next.fail) return { ok: false, error: next.fail };
    return ok(next);
  }
}

/**
 * Deterministic bag-of-words vector for tests: each word adds 1 to one of 16
 * slots, then the vector is normalized. Shared words give a positive cosine.
 */
export function fakeHashedVector(text: string, dimensions = 16): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  for (const word of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (word.length === 0) continue;
    let hash = 0;
    for (const char of word) {
      const code = char.codePointAt(0);
      hash = (hash * 31 + (code ?? 0)) % 1_000_003;
    }
    const slot = hash % dimensions;
    vector[slot] = (vector[slot] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

/** Helper to build a valid tool spec for tests. */
export function fakeToolSpec(name: string): ToolSpec {
  return {
    name,
    description: `Fake tool ${name}`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
  };
}
