import { createServer } from "node:net";
import type {
  ChatMessage,
  ChatRequest,
  EmbeddingProvider,
  EmbedRequest,
  ModelInfo,
  ModelProvider,
  ProviderHealth,
  StreamEvent,
  ToolCall,
  ToolSpec,
} from "@kia/providers";
import { estimateTokens, ProviderError } from "@kia/providers";
import { kiaHome } from "@kia/shared";
import { EMBEDDING_ALIASES, LLAMA_RELEASE } from "./catalog.ts";
import { EngineManager, type InstalledModel } from "./manager.ts";

export interface NativeProviderOptions {
  /** Kia home folder. Defaults to `$KIA_HOME` or `~/.kia`. */
  home?: string;
  /** Override the llama-server binary path (tests). */
  binaryPath?: string;
  /** Use an already running OpenAI-compatible server instead of spawning one (tests). */
  baseUrl?: string;
  /** Context size passed to the server. Defaults to 8192. */
  contextSize?: number;
  /** How long to wait for the server to become ready. Defaults to 120000. */
  startupTimeoutMs?: number;
  /** Request timeout. Defaults to 180000. */
  requestTimeoutMs?: number;
}

interface RunningServer {
  modelId: string;
  url: string;
  proc?: ReturnType<typeof Bun.spawn>;
}

/**
 * Kia's built-in model backend. It runs GGUF models with a bundled llama.cpp
 * `llama-server` process on 127.0.0.1 and speaks the OpenAI-compatible HTTP
 * API to it. No separate model server is needed.
 */
export class NativeProvider implements ModelProvider, EmbeddingProvider {
  readonly id = "native";
  readonly manager: EngineManager;
  private readonly baseUrl: string | undefined;
  private readonly contextSize: number;
  private readonly startupTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private chatServer: RunningServer | undefined;
  private embedServer: RunningServer | undefined;

  constructor(options: NativeProviderOptions = {}) {
    this.manager = new EngineManager({
      home: options.home ?? kiaHome(),
      ...(options.binaryPath ? { binaryPath: options.binaryPath } : {}),
    });
    this.baseUrl = options.baseUrl?.replace(/\/+$/, "");
    this.contextSize = options.contextSize ?? 8192;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 120_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 180_000;
  }

  async chat(
    request: ChatRequest,
  ): Promise<{ ok: true; value: ChatMessage } | { ok: false; error: ProviderError }> {
    let message: ChatMessage = { role: "assistant", content: "" };
    for await (const event of this.stream(request)) {
      if (event.type === "error") return { ok: false, error: event.error };
      if (event.type === "text") message = { ...message, content: message.content + event.delta };
      if (event.type === "tool_call") {
        message = { ...message, toolCalls: [...(message.toolCalls ?? []), event.call] };
      }
    }
    return { ok: true, value: message };
  }

  async *stream(request: ChatRequest): AsyncIterable<StreamEvent> {
    const server = await this.ensureServer("chat", request.model, request.signal);
    if (!server.ok) {
      yield { type: "error", error: server.error };
      return;
    }
    const signal = combineSignals(request.signal, this.requestTimeoutMs);
    let response: Response;
    try {
      response = await fetch(`${server.url}/v1/chat/completions`, {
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
          message: "The engine returned an empty body.",
        }),
      };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const toolCalls = new Map<number, { id: string; name: string; args: string }>();
    let buffer = "";
    let finishReason: "stop" | "tool_calls" | "length" | "cancelled" = "stop";
    let usage: { promptTokens?: number; completionTokens?: number } | undefined;
    let done = false;

    try {
      while (!done) {
        const { value, done: streamDone } = await reader.read();
        if (streamDone) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const rawLine = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (rawLine.length === 0 || rawLine.startsWith(":")) continue;
          if (!rawLine.startsWith("data:")) continue;
          const data = rawLine.slice(5).trim();
          if (data === "[DONE]") {
            done = true;
            break;
          }
          let chunk: OpenAiChunk;
          try {
            chunk = JSON.parse(data) as OpenAiChunk;
          } catch (cause) {
            yield {
              type: "error",
              error: new ProviderError({
                code: "bad_response",
                message: "The engine sent a stream line that is not valid JSON.",
                detail: data.slice(0, 200),
                cause,
              }),
            };
            await reader.cancel();
            return;
          }
          if (chunk.error) {
            yield { type: "error", error: mapEngineError(chunk.error.message ?? "unknown error") };
            await reader.cancel();
            return;
          }
          const choice = chunk.choices?.[0];
          const delta = choice?.delta;
          if (typeof delta?.content === "string" && delta.content.length > 0) {
            yield { type: "text", delta: delta.content };
          }
          for (const call of delta?.tool_calls ?? []) {
            const index = typeof call.index === "number" ? call.index : toolCalls.size;
            const current = toolCalls.get(index) ?? { id: "", name: "", args: "" };
            if (typeof call.id === "string" && call.id.length > 0) current.id = call.id;
            if (typeof call.function?.name === "string") current.name += call.function.name;
            if (typeof call.function?.arguments === "string")
              current.args += call.function.arguments;
            toolCalls.set(index, current);
          }
          if (typeof choice?.finish_reason === "string" && choice.finish_reason.length > 0) {
            finishReason = normalizeFinishReason(choice.finish_reason, toolCalls.size > 0);
          }
          if (chunk.usage) {
            usage = {
              promptTokens: finiteNumber(chunk.usage.prompt_tokens),
              completionTokens: finiteNumber(chunk.usage.completion_tokens),
            };
          }
        }
      }
      const calls: ToolCall[] = [];
      for (const [index, call] of [...toolCalls.entries()].sort((a, b) => a[0] - b[0])) {
        if (call.name.length === 0) continue;
        calls.push({
          id: call.id.length > 0 ? call.id : `call_${index}_${call.name}`,
          name: call.name,
          arguments: parseArguments(call.args),
        });
      }
      for (const call of calls) yield { type: "tool_call", call };
      if (calls.length > 0) finishReason = "tool_calls";
      if (request.signal?.aborted) finishReason = "cancelled";
      yield { type: "done", finishReason, ...(usage ? { usage } : {}) };
    } catch (cause) {
      yield { type: "error", error: mapTransportError(cause, request.signal) };
    } finally {
      reader.releaseLock();
    }
  }

  async embed(
    request: EmbedRequest,
  ): Promise<{ ok: true; value: number[][] } | { ok: false; error: ProviderError }> {
    if (request.input.length === 0) return { ok: true, value: [] };
    const wanted = EMBEDDING_ALIASES[request.model] ?? request.model;
    const server = await this.ensureServer("embedding", wanted, request.signal);
    if (!server.ok) return server;
    const signal = combineSignals(request.signal, this.requestTimeoutMs);
    let response: Response;
    try {
      response = await fetch(`${server.url}/v1/embeddings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: wanted, input: request.input }),
        signal,
      });
    } catch (cause) {
      return { ok: false, error: mapTransportError(cause, request.signal) };
    }
    if (!response.ok) {
      return { ok: false, error: mapHttpError(response.status, await safeText(response)) };
    }
    let body: { data?: Array<{ embedding?: unknown; index?: number }> };
    try {
      body = (await response.json()) as { data?: Array<{ embedding?: unknown; index?: number }> };
    } catch (cause) {
      return {
        ok: false,
        error: new ProviderError({
          code: "bad_response",
          message: "The engine sent an embedding answer that is not valid JSON.",
          cause,
        }),
      };
    }
    const items = Array.isArray(body.data) ? body.data : [];
    if (items.length !== request.input.length) {
      return {
        ok: false,
        error: new ProviderError({
          code: "bad_response",
          message: "The engine returned an unexpected embedding count.",
          detail: `expected ${request.input.length}, got ${items.length}`,
        }),
      };
    }
    const vectors: number[][] = [];
    let dimensions = 0;
    for (const item of items) {
      const vector = item.embedding;
      if (
        !Array.isArray(vector) ||
        vector.length === 0 ||
        vector.some((value) => typeof value !== "number" || !Number.isFinite(value))
      ) {
        return {
          ok: false,
          error: new ProviderError({
            code: "bad_response",
            message: "The engine returned an embedding that is not a number list.",
          }),
        };
      }
      if (dimensions === 0) dimensions = vector.length;
      if (vector.length !== dimensions) {
        return {
          ok: false,
          error: new ProviderError({
            code: "bad_response",
            message: "The engine returned embeddings with different sizes.",
          }),
        };
      }
      vectors.push(vector as number[]);
    }
    return { ok: true, value: vectors };
  }

  async listModels(): Promise<
    { ok: true; value: ModelInfo[] } | { ok: false; error: ProviderError }
  > {
    return { ok: true, value: this.manager.installedModelInfos() };
  }

  async health(): Promise<
    { ok: true; value: ProviderHealth } | { ok: false; error: ProviderError }
  > {
    if (this.baseUrl) return { ok: true, value: { ok: true, version: "test-server" } };
    if (!this.manager.runtimeInstalled()) {
      return {
        ok: false,
        error: new ProviderError({
          code: "provider_unavailable",
          message: "The built-in model engine is not installed yet.",
          detail: "Run `kia engine install` to install the llama.cpp runtime.",
        }),
      };
    }
    return { ok: true, value: { ok: true, version: `llama.cpp ${LLAMA_RELEASE}` } };
  }

  estimateTokens(messages: ChatMessage[]): number {
    return estimateTokens(messages);
  }

  /** Stop every server process started by this provider. */
  async close(): Promise<void> {
    const running = [this.chatServer, this.embedServer].filter(
      (item): item is RunningServer => item !== undefined,
    );
    this.chatServer = undefined;
    this.embedServer = undefined;
    for (const server of running) {
      if (!server.proc) continue;
      try {
        server.proc.kill();
        await Promise.race([server.proc.exited, Bun.sleep(2000)]);
      } catch {
        // The process already stopped.
      }
    }
  }

  private async ensureServer(
    kind: "chat" | "embedding",
    requestedModel: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; url: string } | { ok: false; error: ProviderError }> {
    const resolved = this.resolveModel(requestedModel, kind);
    if (!resolved.ok) return resolved;
    const model = resolved.value;
    if (this.baseUrl) return { ok: true, url: this.baseUrl };
    const current = kind === "chat" ? this.chatServer : this.embedServer;
    if (current && current.modelId === model.spec.id) return { ok: true, url: current.url };
    if (!this.manager.runtimeInstalled()) {
      return {
        ok: false,
        error: new ProviderError({
          code: "provider_unavailable",
          message: "The built-in model engine is not installed yet.",
          detail: "Run `kia engine install --yes` first.",
        }),
      };
    }
    if (current) await this.stopServer(kind);
    const port = await freePort();
    const url = `http://127.0.0.1:${port}`;
    const args = [
      this.manager.binaryPath(),
      "--model",
      model.path,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "-c",
      String(kind === "embedding" ? Math.min(this.contextSize, 2048) : this.contextSize),
      "--no-ui",
    ];
    if (kind === "embedding") args.push("--embedding", "--pooling", "mean");
    let stderrText = "";
    const proc = Bun.spawn(args, {
      stdout: "ignore",
      stderr: "pipe",
    });
    if (proc.stderr && typeof proc.stderr !== "string") {
      void (async () => {
        try {
          const reader = proc.stderr.getReader();
          const decoder = new TextDecoder();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            stderrText = (stderrText + decoder.decode(value, { stream: true })).slice(-4000);
          }
        } catch {
          // Stream closed.
        }
      })();
    }
    const server: RunningServer = { modelId: model.spec.id, url, proc };
    if (kind === "chat") this.chatServer = server;
    else this.embedServer = server;
    const ready = await waitForHealth(
      url,
      this.startupTimeoutMs,
      async () => {
        stderrText = stderrText.slice(-1500);
        await this.stopServer(kind);
        return {
          ok: false as const,
          error: new ProviderError({
            code: "provider_unavailable",
            message: "The built-in model server did not start.",
            detail: stderrText.trim() || `llama-server exited for ${model.spec.id}`,
            recovery: "Run `kia engine install` and check that the model file is complete.",
          }),
        };
      },
      signal,
    );
    if (!ready.ok) return ready;
    return { ok: true, url };
  }

  private async stopServer(kind: "chat" | "embedding"): Promise<void> {
    const server = kind === "chat" ? this.chatServer : this.embedServer;
    if (kind === "chat") this.chatServer = undefined;
    else this.embedServer = undefined;
    if (!server?.proc) return;
    try {
      server.proc.kill();
      await Promise.race([server.proc.exited, Bun.sleep(2000)]);
    } catch {
      // Already stopped.
    }
  }

  private resolveModel(
    requested: string,
    kind: "chat" | "embedding",
  ): { ok: true; value: InstalledModel } | { ok: false; error: ProviderError } {
    const id = EMBEDDING_ALIASES[requested] ?? requested;
    const installed = this.manager.installedModels();
    const found = installed.find((item) => item.spec.id === id || item.spec.fileName === id);
    if (!found) {
      const spec = kind === "embedding" ? "nomic-embed-text-v1.5" : "qwen2.5-3b-instruct";
      return {
        ok: false,
        error: new ProviderError({
          code: "model_not_found",
          message: `The model "${requested}" is not installed in Kia's engine.`,
          detail: `Install a model with: kia engine pull ${requested === id ? id : spec}`,
          recovery: `Install a model with: kia engine pull ${id}`,
        }),
      };
    }
    if (kind === "embedding" && !found.spec.supportsEmbedding) {
      return {
        ok: false,
        error: new ProviderError({
          code: "invalid_request",
          message: `"${requested}" is not an embedding model.`,
          recovery: "Install an embedding model with: kia engine pull nomic-embed-text-v1.5",
        }),
      };
    }
    if (kind === "chat" && found.spec.supportsEmbedding) {
      return {
        ok: false,
        error: new ProviderError({
          code: "invalid_request",
          message: `"${requested}" is an embedding model and cannot chat.`,
          recovery: "Pick a chat model with: kia models",
        }),
      };
    }
    return { ok: true, value: found };
  }

  private chatBody(request: ChatRequest): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages.map(toOpenAiMessage),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((tool: ToolSpec) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
      body.tool_choice = "auto";
    }
    return body;
  }
}

interface OpenAiChunk {
  choices?: Array<{
    delta?: {
      content?: unknown;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  error?: { message?: string };
}

function toOpenAiMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId ?? "",
      content: message.content,
    };
  }
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: message.content.length > 0 ? message.content : "",
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments) },
      })),
    };
  }
  return { role: message.role, content: message.content };
}

function normalizeFinishReason(
  raw: string,
  sawToolCall: boolean,
): "stop" | "tool_calls" | "length" {
  if (sawToolCall || raw === "tool_calls") return "tool_calls";
  if (raw === "length") return "length";
  return "stop";
}

function parseArguments(raw: string): Record<string, unknown> {
  const text = raw.trim();
  if (text.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to an empty object.
  }
  return {};
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeout;
  return AbortSignal.any([signal, timeout]);
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHealth(
  url: string,
  timeoutMs: number,
  onFail: () => Promise<{ ok: false; error: ProviderError }>,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; error: ProviderError }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      return {
        ok: false,
        error: new ProviderError({ code: "cancelled", message: "The request was cancelled." }),
      };
    }
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) return { ok: true };
    } catch {
      // Not ready yet.
    }
    await Bun.sleep(250);
  }
  return await onFail();
}

function mapEngineError(message: string): ProviderError {
  return new ProviderError({
    code: "bad_response",
    message: "The built-in model server reported an error.",
    detail: message,
  });
}

function mapHttpError(status: number, body: string): ProviderError {
  if (status === 404) {
    return new ProviderError({
      code: "model_not_found",
      message: "The model was not found in the engine.",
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
    message: "Could not reach the built-in model server.",
    detail: cause instanceof Error ? cause.message : String(cause),
    cause,
  });
}
