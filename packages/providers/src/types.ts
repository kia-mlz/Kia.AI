import type { Result } from "@kia/shared";
import type { ProviderError } from "./errors.ts";

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments. An empty object when the model gave none. */
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  /** Tool calls requested by the assistant in this message. */
  toolCalls?: ToolCall[];
  /** For role `tool`: the id of the tool call this message answers. */
  toolCallId?: string;
  /** For role `tool`: the name of the tool. */
  name?: string;
}

/** JSON Schema subset used for tool parameters. */
export interface JsonSchema {
  type: "object";
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export type FinishReason = "stop" | "tool_calls" | "length" | "cancelled";

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
}

/** One event in a streaming answer. A stream ends with `done` or `error`. */
export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "done"; finishReason: FinishReason; usage?: TokenUsage }
  | { type: "error"; error: ProviderError };

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

/** Static information about a model. Capability flags come from the provider, not the name. */
export interface ModelInfo {
  id: string;
  provider: string;
  family?: string;
  parameterSize?: string;
  quantization?: string;
  contextWindow?: number;
  sizeBytes?: number;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsEmbedding: boolean;
  supportsStreaming: boolean;
}

export interface ProviderHealth {
  ok: boolean;
  version?: string;
}

export interface EmbedRequest {
  /** Embedding model name on the local server. */
  model: string;
  /** Texts to embed. Order matches the returned vectors. */
  input: string[];
  signal?: AbortSignal;
}

/**
 * Optional capability for providers that can make local embeddings. Embedding
 * is a separate interface so a chat provider does not need it.
 */
export interface EmbeddingProvider {
  readonly id: string;
  embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>>;
}

/**
 * The one interface every model backend implements. The agent runtime depends
 * only on this shape, never on a specific server.
 */
export interface ModelProvider {
  readonly id: string;
  /** One-shot chat. Returns the complete assistant message. */
  chat(request: ChatRequest): Promise<Result<ChatMessage, ProviderError>>;
  /** Streaming chat. Ends with a `done` event, or an `error` event on failure. */
  stream(request: ChatRequest): AsyncIterable<StreamEvent>;
  /** List locally available models with their reported capabilities. */
  listModels(signal?: AbortSignal): Promise<Result<ModelInfo[], ProviderError>>;
  /** Check whether the backend is reachable. */
  health(signal?: AbortSignal): Promise<Result<ProviderHealth, ProviderError>>;
  /** Rough token estimate for context-budget checks. Not billing-accurate. */
  estimateTokens(messages: ChatMessage[]): number;
}

/**
 * Rough token estimate: about four characters per token, plus a small fixed
 * cost per message. Deliberately simple and provider-independent.
 */
export function estimateTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    let chars = message.content.length + 4;
    for (const call of message.toolCalls ?? []) {
      chars += call.name.length + JSON.stringify(call.arguments).length + 8;
    }
    total += Math.max(1, Math.ceil(chars / 4));
  }
  return total;
}
