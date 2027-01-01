import { err, ok, type Result } from "@kia/shared";
import { ProviderError, toProviderError } from "./errors.ts";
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
  type TokenUsage,
  type ToolCall,
} from "./types.ts";

export interface CloudProviderOptions {
  /** Base URL of the Kia.AI cloud API gateway, for example `https://api.kia.ai`. */
  baseUrl: string;
  /** Bearer token for the signed-in Kia.AI account. Sent only in the Authorization header. */
  apiKey?: string;
  /** Request timeout in milliseconds. Defaults to 120000. */
  timeoutMs?: number;
  /** Fetch implementation. Injected by tests. Defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
}

export const CLOUD_API_VERSION = "v1";

const DEFAULT_TIMEOUT_MS = 120_000;
const CLIENT_HEADER = "desktop/0.1";

/**
 * Adapter for the Kia.AI cloud API gateway. The model runs on remote cloud
 * infrastructure; this client only sends HTTPS requests and reads the answer.
 *
 * Contract (version v1):
 * - `GET  /v1/health`      -> `{ ok, version?, deployment? }`
 * - `GET  /v1/models`      -> `{ models: [{ id, family?, contextWindow?, ... }] }`
 * - `POST /v1/chat/stream` -> Server-Sent Events, each `data:` line is a JSON
 *   stream event (`text`, `tool_call`, `done`, `error`), then `data: [DONE]`.
 * - `POST /v1/embeddings`  -> `{ embeddings: number[][] }`
 *
 * Every failure becomes a ProviderError with a stable code and a recovery hint.
 */
export class CloudProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "cloud";
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CloudProviderOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async chat(request: ChatRequest): Promise<Result<ChatMessage, ProviderError>> {
    let message: ChatMessage = { role: "assistant", content: "" };
    for await (const event of this.stream(request)) {
      if (event.type === "error") return err(event.error);
      if (event.type === "text") message = { ...message, content: message.content + event.delta };
      if (event.type === "tool_call") {
        message = { ...message, toolCalls: [...(message.toolCalls ?? []), event.call] };
      }
    }
    return ok(message);
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const signal = combineSignals(request.signal, this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${CLOUD_API_VERSION}/chat/stream`, {
        method: "POST",
        headers: this.headers("text/event-stream"),
        body: JSON.stringify(this.chatBody(request)),
        signal,
      });
    } catch (cause) {
      yield { type: "error", error: mapTransportError(cause, request.signal) };
      return;
    }

    if (!response.ok) {
      yield { type: "error", error: mapHttpError(response.status, await safeText(response)) };
      return;
    }
    if (!response.body) {
      yield {
        type: "error",
        error: new ProviderError({
          code: "bad_response",
          message: "The Kia.AI cloud API returned an empty answer.",
        }),
      };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finishReason: "stop" | "tool_calls" | "length" | "cancelled" = "stop";
    let usage: TokenUsage | undefined;
    let sawToolCall = false;
    let toolCallCount = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const raw = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (raw.length === 0 || raw.startsWith(":") || raw.startsWith("event:")) continue;
          if (!raw.startsWith("data:")) continue;
          const payload = raw.slice(5).trim();
          if (payload === "[DONE]") continue;
          const parsed = parseEvent(payload);
          if (!parsed.ok) {
            yield { type: "error", error: parsed.error };
            await reader.cancel();
            return;
          }
          const event = parsed.value;
          if (event.type === "error") {
            yield { type: "error", error: mapStreamError(event) };
            await reader.cancel();
            return;
          }
          if (event.type === "text" && typeof event.delta === "string") {
            yield { type: "text", delta: event.delta };
          }
          if (event.type === "tool_call") {
            sawToolCall = true;
            toolCallCount += 1;
            yield { type: "tool_call", call: normalizeToolCall(event.call, toolCallCount) };
          }
          if (event.type === "done") {
            finishReason =
              event.finishReason === "length"
                ? "length"
                : sawToolCall || event.finishReason === "tool_calls"
                  ? "tool_calls"
                  : "stop";
            usage = toUsage(event.usage);
          }
        }
      }
      if (finishReason === "stop" && sawToolCall) finishReason = "tool_calls";
      yield { type: "done", finishReason, ...(usage ? { usage } : {}) };
    } catch (cause) {
      yield { type: "error", error: mapTransportError(cause, request.signal) };
    } finally {
      reader.releaseLock();
    }
  }

  async listModels(signal?: AbortSignal): Promise<Result<ModelInfo[], ProviderError>> {
    const result = await this.getJson<{ models?: unknown }>(`/models`, signal);
    if (!result.ok) return result;
    const rawModels = Array.isArray(result.value.models) ? result.value.models : [];
    const models: ModelInfo[] = [];
    for (const raw of rawModels as Array<Record<string, unknown>>) {
      if (typeof raw.id !== "string" || raw.id.length === 0) continue;
      models.push({
        id: raw.id,
        provider: this.id,
        ...(typeof raw.family === "string" ? { family: raw.family } : {}),
        ...(typeof raw.parameterSize === "string" ? { parameterSize: raw.parameterSize } : {}),
        ...(typeof raw.quantization === "string" ? { quantization: raw.quantization } : {}),
        ...(finiteNumber(raw.contextWindow) !== undefined
          ? { contextWindow: finiteNumber(raw.contextWindow) }
          : {}),
        ...(finiteNumber(raw.sizeBytes) !== undefined
          ? { sizeBytes: finiteNumber(raw.sizeBytes) }
          : {}),
        supportsTools: raw.supportsTools !== false,
        supportsVision: raw.supportsVision === true,
        supportsEmbedding: raw.supportsEmbedding === true,
        supportsStreaming: raw.supportsStreaming !== false,
      });
    }
    return ok(models);
  }

  /** Cloud embeddings through `/v1/embeddings`. Nothing is downloaded locally. */
  async embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>> {
    if (request.input.length === 0) return ok([]);
    const result = await this.postJson<{ embeddings?: unknown }>(
      `/embeddings`,
      { model: request.model, input: request.input },
      request.signal,
    );
    if (!result.ok) return result;
    const raw = result.value.embeddings;
    if (!Array.isArray(raw) || raw.length !== request.input.length) {
      return err(
        new ProviderError({
          code: "bad_response",
          message: "The Kia.AI cloud API returned an unexpected embedding result.",
          detail: `expected ${request.input.length} vectors`,
        }),
      );
    }
    const vectors: number[][] = [];
    let dimensions = 0;
    for (const item of raw) {
      if (!Array.isArray(item) || item.some((v) => typeof v !== "number" || !Number.isFinite(v))) {
        return err(
          new ProviderError({
            code: "bad_response",
            message: "The Kia.AI cloud API returned an embedding that is not a number list.",
          }),
        );
      }
      if (dimensions === 0) dimensions = item.length;
      if (item.length === 0 || item.length !== dimensions) {
        return err(
          new ProviderError({
            code: "bad_response",
            message: "The Kia.AI cloud API returned embeddings with different sizes.",
          }),
        );
      }
      vectors.push(item as number[]);
    }
    return ok(vectors);
  }

  async health(signal?: AbortSignal): Promise<Result<ProviderHealth, ProviderError>> {
    const result = await this.getJson<{ ok?: unknown; version?: unknown }>(`/health`, signal);
    if (!result.ok) return result;
    return ok({
      ok: result.value.ok !== false,
      ...(typeof result.value.version === "string" ? { version: result.value.version } : {}),
    });
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  private headers(accept: string): Record<string, string> {
    return {
      accept,
      "content-type": "application/json",
      "x-kia-client": CLIENT_HEADER,
      "x-kia-request-id": crypto.randomUUID(),
      ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
    };
  }

  private chatBody(request: ChatRequest): Record<string, unknown> {
    return {
      model: request.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.toolCalls ? { toolCalls: message.toolCalls } : {}),
        ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
        ...(message.name ? { name: message.name } : {}),
      })),
      ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { maxTokens: request.maxTokens } : {}),
      stream: true,
    };
  }

  private async getJson<T>(path: string, signal?: AbortSignal): Promise<Result<T, ProviderError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${CLOUD_API_VERSION}${path}`, {
        method: "GET",
        headers: this.headers("application/json"),
        signal: combineSignals(signal, this.timeoutMs),
      });
    } catch (cause) {
      return err(mapTransportError(cause, signal));
    }
    return this.readJson<T>(response);
  }

  private async postJson<T>(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Result<T, ProviderError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/${CLOUD_API_VERSION}${path}`, {
        method: "POST",
        headers: this.headers("application/json"),
        body: JSON.stringify(body),
        signal: combineSignals(signal, this.timeoutMs),
      });
    } catch (cause) {
      return err(mapTransportError(cause, signal));
    }
    return this.readJson<T>(response);
  }

  private async readJson<T>(response: Response): Promise<Result<T, ProviderError>> {
    if (!response.ok) {
      return err(mapHttpError(response.status, await safeText(response)));
    }
    try {
      return ok((await response.json()) as T);
    } catch (cause) {
      return err(
        new ProviderError({
          code: "bad_response",
          message: "The Kia.AI cloud API sent an answer that is not valid JSON.",
          detail: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
      );
    }
  }
}

interface CloudStreamEvent {
  type?: unknown;
  delta?: unknown;
  call?: unknown;
  finishReason?: unknown;
  usage?: unknown;
  code?: unknown;
  message?: unknown;
}

function parseEvent(payload: string): Result<CloudStreamEvent, ProviderError> {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (parsed === null || typeof parsed !== "object") throw new Error("not an object");
    return ok(parsed as CloudStreamEvent);
  } catch (cause) {
    return err(
      new ProviderError({
        code: "bad_response",
        message: "The Kia.AI cloud API sent a stream event that is not valid JSON.",
        detail: payload.slice(0, 200),
        cause,
      }),
    );
  }
}

function normalizeToolCall(raw: unknown, index: number): ToolCall {
  const value = (raw ?? {}) as Record<string, unknown>;
  const name = typeof value.name === "string" ? value.name : "";
  const args =
    value.arguments !== null && typeof value.arguments === "object"
      ? (value.arguments as Record<string, unknown>)
      : {};
  return {
    id: typeof value.id === "string" && value.id.length > 0 ? value.id : `call_${index}`,
    name,
    arguments: args,
  };
}

function mapStreamError(event: CloudStreamEvent): ProviderError {
  const code = typeof event.code === "string" ? event.code : "bad_response";
  const message =
    typeof event.message === "string" && event.message.length > 0
      ? event.message
      : "The Kia.AI cloud API reported an error in the stream.";
  if (
    code === "unauthorized" ||
    code === "quota_exceeded" ||
    code === "rate_limited" ||
    code === "model_not_found" ||
    code === "invalid_request" ||
    code === "timeout" ||
    code === "provider_unavailable" ||
    code === "bad_response"
  ) {
    return new ProviderError({ code, message, detail: message });
  }
  return new ProviderError({ code: "bad_response", message, detail: message });
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

function toUsage(raw: unknown): TokenUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const usage: TokenUsage = {};
  const prompt = finiteNumber(value.promptTokens);
  const completion = finiteNumber(value.completionTokens);
  if (prompt !== undefined) usage.promptTokens = prompt;
  if (completion !== undefined) usage.completionTokens = completion;
  return usage.promptTokens === undefined && usage.completionTokens === undefined
    ? undefined
    : usage;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function mapHttpError(status: number, body: string): ProviderError {
  const detail = `${status}: ${body.slice(0, 300)}`;
  if (status === 401 || status === 403) {
    return new ProviderError({
      code: "unauthorized",
      message: "The Kia.AI cloud API did not accept your sign-in.",
      detail,
      recovery: "Set KIA_CLOUD_API_KEY to a valid key, or sign in again.",
    });
  }
  if (status === 402) {
    return new ProviderError({
      code: "quota_exceeded",
      message: "Your Kia.AI usage quota is used up.",
      detail,
      recovery: "Wait for the quota to reset or raise the limit in your account settings.",
    });
  }
  if (status === 404) {
    return new ProviderError({
      code: "model_not_found",
      message: "The model was not found on the Kia.AI service.",
      detail,
      recovery: "Run `kia models` to see the models the service offers.",
    });
  }
  if (status === 429) {
    return new ProviderError({
      code: "rate_limited",
      message: "The Kia.AI service is busy or rate limited.",
      detail,
    });
  }
  if (status === 400 || status === 422) {
    return new ProviderError({
      code: "invalid_request",
      message: "The Kia.AI service rejected the request.",
      detail,
    });
  }
  if (status >= 500) {
    return new ProviderError({
      code: "provider_unavailable",
      message: "The Kia.AI service had an internal error.",
      detail,
    });
  }
  return new ProviderError({
    code: "unknown",
    message: "The Kia.AI service returned an unexpected status.",
    detail,
  });
}

function mapTransportError(cause: unknown, callerSignal: AbortSignal | undefined): ProviderError {
  if (callerSignal?.aborted) {
    return new ProviderError({
      code: "cancelled",
      message: "The request was cancelled.",
      cause,
    });
  }
  if (cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError")) {
    return new ProviderError({
      code: "timeout",
      message: "The Kia.AI service did not answer in time.",
      detail: cause.message,
      cause,
    });
  }
  return new ProviderError({
    code: "provider_unavailable",
    message: "Could not reach the Kia.AI cloud API.",
    detail:
      toProviderError(cause).detail ?? (cause instanceof Error ? cause.message : String(cause)),
    recovery: "Check your internet connection and the service address, then run `kia doctor`.",
    cause,
  });
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}
