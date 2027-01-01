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
  type ToolCall,
  type ToolSpec,
} from "./types.ts";

export interface OllamaProviderOptions {
  /** Base URL of the Ollama server. Defaults to `http://127.0.0.1:11434`. */
  baseUrl?: string;
  /** Request timeout in milliseconds. Defaults to 120000. */
  timeoutMs?: number;
  /** Fetch implementation. Injected by tests. Defaults to `globalThis.fetch`. */
  fetch?: typeof fetch;
}

interface OllamaToolCall {
  function?: { name?: unknown; arguments?: unknown };
}

interface OllamaChatLine {
  message?: {
    role?: unknown;
    content?: unknown;
    tool_calls?: unknown;
  };
  done?: unknown;
  done_reason?: unknown;
  prompt_eval_count?: unknown;
  eval_count?: unknown;
  error?: unknown;
}

interface OllamaTag {
  name?: unknown;
  model?: unknown;
  size?: unknown;
  details?: {
    family?: unknown;
    parameter_size?: unknown;
    quantization_level?: unknown;
  };
}

interface OllamaShow {
  capabilities?: unknown;
  model_info?: Record<string, unknown>;
}

const DEFAULT_BASE_URL = "http://127.0.0.1:11434";
const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Adapter for a local Ollama server. Talks to the documented HTTP API
 * (`/api/version`, `/api/tags`, `/api/show`, `/api/chat`) and normalizes every
 * failure into a ProviderError.
 */
export class OllamaProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "ollama";
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OllamaProviderOptions = {}) {
    this.baseUrl = stripTrailingSlash(options.baseUrl ?? DEFAULT_BASE_URL);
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
      response = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(this.chatBody(request)),
        signal,
      });
    } catch (cause) {
      yield { type: "error", error: mapTransportError(cause, request.signal) };
      return;
    }

    if (!response.ok) {
      const text = await safeText(response);
      yield { type: "error", error: mapHttpError(response.status, text) };
      return;
    }
    if (!response.body) {
      yield {
        type: "error",
        error: new ProviderError({
          code: "bad_response",
          message: "The model server returned an empty body.",
        }),
      };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finishReason: "stop" | "tool_calls" | "length" | "cancelled" = "stop";
    let usage: { promptTokens?: number; completionTokens?: number } | undefined;
    let sawToolCall = false;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (line.length === 0) continue;
          const parsed = parseLine(line);
          if (!parsed.ok) {
            yield { type: "error", error: parsed.error };
            await reader.cancel();
            return;
          }
          const data = parsed.value;
          if (typeof data.error === "string") {
            yield { type: "error", error: mapOllamaError(data.error) };
            await reader.cancel();
            return;
          }
          const content = typeof data.message?.content === "string" ? data.message.content : "";
          if (content.length > 0) yield { type: "text", delta: content };
          for (const call of normalizeToolCalls(data.message?.tool_calls)) {
            sawToolCall = true;
            yield { type: "tool_call", call };
          }
          if (data.done === true) {
            finishReason = normalizeFinishReason(data.done_reason, sawToolCall);
            usage = {
              promptTokens: finiteNumber(data.prompt_eval_count),
              completionTokens: finiteNumber(data.eval_count),
            };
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
    const result = await this.getJson<{ models?: unknown }>("/api/tags", signal);
    if (!result.ok) return result;
    const rawModels = Array.isArray(result.value.models) ? result.value.models : [];
    const models: ModelInfo[] = [];
    for (const raw of rawModels as OllamaTag[]) {
      const id =
        typeof raw.name === "string" ? raw.name : typeof raw.model === "string" ? raw.model : "";
      if (id.length === 0) continue;
      models.push(await this.describeModel(raw, id, signal));
    }
    return ok(models);
  }

  /**
   * Local embeddings through Ollama's `/api/embed`. The model must be installed
   * (for example `nomic-embed-text`). Nothing is downloaded here.
   */
  async embed(request: EmbedRequest): Promise<Result<number[][], ProviderError>> {
    if (request.input.length === 0) return ok([]);
    const result = await this.postJson<{ embeddings?: unknown }>(
      "/api/embed",
      { model: request.model, input: request.input },
      request.signal,
    );
    if (!result.ok) return result;
    const raw = result.value.embeddings;
    if (!Array.isArray(raw) || raw.length !== request.input.length) {
      return err(
        new ProviderError({
          code: "bad_response",
          message: "The model server returned an unexpected embedding result.",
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
            message: "The model server returned an embedding that is not a number list.",
          }),
        );
      }
      if (dimensions === 0) dimensions = item.length;
      if (item.length === 0 || item.length !== dimensions) {
        return err(
          new ProviderError({
            code: "bad_response",
            message: "The model server returned embeddings with different sizes.",
          }),
        );
      }
      vectors.push(item as number[]);
    }
    return ok(vectors);
  }

  async health(signal?: AbortSignal): Promise<Result<ProviderHealth, ProviderError>> {
    const result = await this.getJson<{ version?: unknown }>("/api/version", signal);
    if (!result.ok) return result;
    return ok({
      ok: true,
      ...(typeof result.value.version === "string" ? { version: result.value.version } : {}),
    });
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  private async describeModel(
    raw: OllamaTag,
    id: string,
    signal?: AbortSignal,
  ): Promise<ModelInfo> {
    const shown = await this.postJson<OllamaShow>("/api/show", { model: id }, signal);
    const capabilities: string[] = [];
    let contextWindow: number | undefined;
    if (shown.ok) {
      if (Array.isArray(shown.value.capabilities)) {
        for (const capability of shown.value.capabilities) {
          if (typeof capability === "string") capabilities.push(capability);
        }
      }
      contextWindow = extractContextWindow(shown.value.model_info);
    }
    return {
      id,
      provider: this.id,
      ...(typeof raw.details?.family === "string" ? { family: raw.details.family } : {}),
      ...(typeof raw.details?.parameter_size === "string"
        ? { parameterSize: raw.details.parameter_size }
        : {}),
      ...(typeof raw.details?.quantization_level === "string"
        ? { quantization: raw.details.quantization_level }
        : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(finiteNumber(raw.size) !== undefined ? { sizeBytes: finiteNumber(raw.size) } : {}),
      supportsTools: capabilities.includes("tools"),
      supportsVision: capabilities.includes("vision"),
      supportsEmbedding: capabilities.includes("embedding"),
      supportsStreaming: true,
    };
  }

  private async getJson<T>(path: string, signal?: AbortSignal): Promise<Result<T, ProviderError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "GET",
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
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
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
          message: "The model server sent an answer that is not valid JSON.",
          detail: cause instanceof Error ? cause.message : String(cause),
          cause,
        }),
      );
    }
  }

  private chatBody(request: ChatRequest): Record<string, unknown> {
    const options: Record<string, unknown> = {};
    if (request.temperature !== undefined) options.temperature = request.temperature;
    if (request.maxTokens !== undefined) options.num_predict = request.maxTokens;
    return {
      model: request.model,
      messages: request.messages.map(toOllamaMessage),
      ...(request.tools && request.tools.length > 0
        ? {
            tools: request.tools.map((tool: ToolSpec) => ({
              type: "function",
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.parameters,
              },
            })),
          }
        : {}),
      stream: true,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    };
  }
}

function toOllamaMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", content: message.content, tool_name: message.name ?? "" };
  }
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.toolCalls.map((call) => ({
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseLine(line: string): Result<OllamaChatLine, ProviderError> {
  try {
    const parsed: unknown = JSON.parse(line);
    if (parsed === null || typeof parsed !== "object") throw new Error("not an object");
    return ok(parsed as OllamaChatLine);
  } catch (cause) {
    return err(
      new ProviderError({
        code: "bad_response",
        message: "The model server sent a stream line that is not valid JSON.",
        detail: line.slice(0, 200),
        cause,
      }),
    );
  }
}

function normalizeToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCall[] = [];
  let index = 0;
  for (const item of raw as OllamaToolCall[]) {
    const name = item.function?.name;
    if (typeof name !== "string" || name.length === 0) continue;
    const args = item.function?.arguments;
    calls.push({
      id: `call_${index++}_${name}`,
      name,
      arguments: args !== null && typeof args === "object" ? (args as Record<string, unknown>) : {},
    });
  }
  return calls;
}

function normalizeFinishReason(
  raw: unknown,
  sawToolCall: boolean,
): "stop" | "tool_calls" | "length" {
  if (sawToolCall) return "tool_calls";
  if (raw === "length") return "length";
  return "stop";
}

function extractContextWindow(info: Record<string, unknown> | undefined): number | undefined {
  if (!info) return undefined;
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith(".context_length") && typeof value === "number" && value > 0) return value;
  }
  return undefined;
}

function mapHttpError(status: number, body: string): ProviderError {
  if (status === 404) {
    return new ProviderError({
      code: "model_not_found",
      message: "The model was not found on the server.",
      detail: `${status}: ${body.slice(0, 300)}`,
    });
  }
  if (status === 400) {
    return new ProviderError({
      code: "invalid_request",
      message: "The model server rejected the request.",
      detail: `${status}: ${body.slice(0, 300)}`,
    });
  }
  if (status === 429) {
    return new ProviderError({
      code: "rate_limited",
      message: "The model server is busy.",
      detail: `${status}: ${body.slice(0, 300)}`,
    });
  }
  return new ProviderError({
    code: status >= 500 ? "provider_unavailable" : "unknown",
    message:
      status >= 500
        ? "The model server had an internal error."
        : "The model server returned an unexpected status.",
    detail: `${status}: ${body.slice(0, 300)}`,
  });
}

function mapOllamaError(message: string): ProviderError {
  const lower = message.toLowerCase();
  if (lower.includes("not found") || lower.includes("pull")) {
    return new ProviderError({
      code: "model_not_found",
      message: "The model was not found on the server.",
      detail: message,
    });
  }
  return new ProviderError({
    code: "bad_response",
    message: "The model server reported an error.",
    detail: message,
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
      message: "The model server did not answer in time.",
      detail: cause.message,
      cause,
    });
  }
  return new ProviderError({
    code: "provider_unavailable",
    message: "Could not reach the local model server.",
    detail:
      toProviderError(cause).detail ?? (cause instanceof Error ? cause.message : String(cause)),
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
