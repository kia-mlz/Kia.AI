import { describe, expect, test } from "bun:test";
import {
  FakeProvider,
  fakeHashedVector,
  OllamaProvider,
  ProviderError,
  type StreamEvent,
  toProviderError,
} from "../src/index.ts";

function ndjsonResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("FakeProvider", () => {
  test("streams scripted text in chunks and ends with done", async () => {
    const provider = new FakeProvider([{ text: "hello world" }], { chunkSize: 4 });
    const events = await collect(
      provider.stream({ model: "fake-model", messages: [{ role: "user", content: "hi" }] }),
    );
    const text = events
      .filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("hello world");
    expect(events.at(-1)).toEqual({ type: "done", finishReason: "stop" });
    expect(provider.remaining).toBe(0);
    expect(provider.requests).toHaveLength(1);
  });

  test("returns scripted tool calls and a tool_calls finish reason", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }] },
    ]);
    const result = await provider.chat({ model: "fake-model", messages: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.toolCalls).toEqual([
      { id: "c1", name: "read_file", arguments: { path: "a.txt" } },
    ]);
  });

  test("surfaces a scripted failure as an error event", async () => {
    const error = new ProviderError({ code: "timeout", message: "slow" });
    const provider = new FakeProvider([{ fail: error }]);
    const events = await collect(provider.stream({ model: "fake-model", messages: [] }));
    expect(events).toEqual([{ type: "error", error }]);
  });

  test("reports health and models, and can be marked down", async () => {
    expect((await new FakeProvider().health()).ok).toBe(true);
    const down = new FakeProvider([], { healthy: false });
    const health = await down.health();
    expect(health.ok).toBe(false);
    if (!health.ok) expect(health.error.code).toBe("provider_unavailable");
  });

  test("embeds with a deterministic hashed vector or scripted answers", async () => {
    const provider = new FakeProvider([], {
      embeddings: [
        [[1, 0]],
        [
          [1, 0],
          [0, 1],
        ],
      ],
    });
    const mismatch = await provider.embed({ model: "embed-m", input: ["a", "b"] });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.error.code).toBe("bad_response");
    const scripted = await provider.embed({ model: "embed-m", input: ["a", "b"] });
    expect(scripted).toEqual({
      ok: true,
      value: [
        [1, 0],
        [0, 1],
      ],
    });
    expect(provider.embedRequests).toHaveLength(2);

    const hashed = await provider.embed({ model: "embed-m", input: ["red apple", "green apple"] });
    expect(hashed.ok).toBe(true);
    if (hashed.ok) {
      expect(hashed.value).toHaveLength(2);
      expect(hashed.value[0]).toHaveLength(16);
      expect(hashed.value[0]).not.toEqual(hashed.value[1]);
      expect(hashed.value[0]).toEqual(fakeHashedVector("red apple"));
    }
    expect(await provider.embed({ model: "embed-m", input: [] })).toEqual({ ok: true, value: [] });
  });

  test("stop on an aborted signal", async () => {
    const provider = new FakeProvider([{ text: "abc" }]);
    const controller = new AbortController();
    controller.abort();
    const events = await collect(
      provider.stream({ model: "fake-model", messages: [], signal: controller.signal }),
    );
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") expect(events[0].error.code).toBe("cancelled");
  });
});

describe("OllamaProvider", () => {
  test("streams text, tool calls, and usage from NDJSON", async () => {
    const calls: string[] = [];
    const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return ndjsonResponse([
        JSON.stringify({ message: { role: "assistant", content: "Hel" }, done: false }),
        JSON.stringify({ message: { role: "assistant", content: "lo" }, done: false }),
        JSON.stringify({
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ function: { name: "read_file", arguments: { path: "a.txt" } } }],
          },
          done: false,
        }),
        JSON.stringify({
          message: { role: "assistant", content: "" },
          done: true,
          done_reason: "stop",
          prompt_eval_count: 12,
          eval_count: 5,
        }),
      ]);
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const events = await collect(
      provider.stream({
        model: "qwen2.5-coder:7b",
        messages: [{ role: "user", content: "hi" }],
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
      }),
    );
    expect(calls).toEqual(["POST http://127.0.0.1:11434/api/chat"]);
    const text = events
      .filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Hello");
    const toolCall = events.find((e) => e.type === "tool_call");
    expect(toolCall).toMatchObject({
      type: "tool_call",
      call: { name: "read_file", arguments: { path: "a.txt" } },
    });
    const done = events.at(-1);
    expect(done).toMatchObject({
      type: "done",
      finishReason: "tool_calls",
      usage: { promptTokens: 12, completionTokens: 5 },
    });
  });

  test("sends tool results and tool definitions in the request body", async () => {
    let sent: Record<string, unknown> = {};
    const fetchStub = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return ndjsonResponse([
        JSON.stringify({ message: { content: "ok" }, done: true, done_reason: "stop" }),
      ]);
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const result = await provider.chat({
      model: "m",
      messages: [
        { role: "user", content: "read it" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "1", name: "read_file", arguments: { path: "a.txt" } }],
        },
        { role: "tool", content: "file body", toolCallId: "1", name: "read_file" },
      ],
      temperature: 0.2,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.content).toBe("ok");
    expect(sent.stream).toBe(true);
    expect(sent.options).toEqual({ temperature: 0.2 });
    expect(sent.messages).toEqual([
      { role: "user", content: "read it" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ function: { name: "read_file", arguments: { path: "a.txt" } } }],
      },
      { role: "tool", content: "file body", tool_name: "read_file" },
    ]);
  });

  test("maps a connection failure to provider_unavailable", async () => {
    const fetchStub = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const health = await provider.health();
    expect(health.ok).toBe(false);
    if (!health.ok) {
      expect(health.error.code).toBe("provider_unavailable");
      expect(health.error.retryable).toBe(true);
      expect(health.error.recovery.length).toBeGreaterThan(0);
    }
  });

  test("maps HTTP 404 to model_not_found and 500 to provider_unavailable", async () => {
    const notFound = new OllamaProvider({
      fetch: (async () =>
        jsonResponse({ error: "model not found" }, 404)) as unknown as typeof fetch,
    });
    const result = await notFound.chat({ model: "missing", messages: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("model_not_found");

    const serverError = new OllamaProvider({
      fetch: (async () => jsonResponse({ error: "boom" }, 500)) as unknown as typeof fetch,
    });
    const failed = await serverError.chat({ model: "m", messages: [] });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.code).toBe("provider_unavailable");
      expect(failed.error.retryable).toBe(true);
    }
  });

  test("maps an in-stream error object to an error event", async () => {
    const provider = new OllamaProvider({
      fetch: (async () =>
        ndjsonResponse([
          JSON.stringify({ error: "model 'x' not found, try pulling it first" }),
        ])) as unknown as typeof fetch,
    });
    const events = await collect(provider.stream({ model: "x", messages: [] }));
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") expect(events[0].error.code).toBe("model_not_found");
  });

  test("maps a caller abort to cancelled", async () => {
    const fetchStub = (async (_input: string | URL | Request, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const controller = new AbortController();
    const pending = collect(
      provider.stream({ model: "m", messages: [], signal: controller.signal }),
    );
    controller.abort();
    const events = await pending;
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") expect(events[0].error.code).toBe("cancelled");
  });

  test("lists models with capabilities and context window from /api/show", async () => {
    const fetchStub = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return jsonResponse({
          models: [
            {
              name: "qwen2.5-coder:7b",
              size: 4683075271,
              details: { family: "qwen2", parameter_size: "7.6B", quantization_level: "Q4_K_M" },
            },
            { name: "llava:7b", details: { family: "llama" } },
          ],
        });
      }
      if (url.endsWith("/api/show")) {
        return jsonResponse({
          capabilities: ["completion", "tools", "vision"],
          model_info: { "qwen2.context_length": 32768 },
        });
      }
      return jsonResponse({}, 404);
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const result = await provider.listModels();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]).toMatchObject({
      id: "qwen2.5-coder:7b",
      provider: "ollama",
      family: "qwen2",
      parameterSize: "7.6B",
      quantization: "Q4_K_M",
      contextWindow: 32768,
      supportsTools: true,
      supportsVision: true,
      supportsEmbedding: false,
      supportsStreaming: true,
    });
  });

  test("embeds through /api/embed and validates the answer", async () => {
    const calls: string[] = [];
    let sent: Record<string, unknown> = {};
    const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return jsonResponse({
        embeddings: [
          [0.1, 0.2],
          [0.3, 0.4],
        ],
      });
    }) as unknown as typeof fetch;
    const provider = new OllamaProvider({ fetch: fetchStub });
    const result = await provider.embed({ model: "nomic-embed-text", input: ["one", "two"] });
    expect(result).toEqual({
      ok: true,
      value: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
    });
    expect(calls).toEqual(["POST http://127.0.0.1:11434/api/embed"]);
    expect(sent).toEqual({ model: "nomic-embed-text", input: ["one", "two"] });

    // Empty input makes no request.
    expect(await provider.embed({ model: "nomic-embed-text", input: [] })).toEqual({
      ok: true,
      value: [],
    });
    expect(calls).toHaveLength(1);
  });

  test("embed maps a missing model and a bad answer to provider errors", async () => {
    const missing = new OllamaProvider({
      fetch: (async () =>
        jsonResponse({ error: "model not found" }, 404)) as unknown as typeof fetch,
    });
    const notFound = await missing.embed({ model: "missing", input: ["x"] });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) {
      expect(notFound.error.code).toBe("model_not_found");
      expect(notFound.error.recovery).toContain("Pull the model");
    }

    const short = new OllamaProvider({
      fetch: (async () => jsonResponse({ embeddings: [[0.1, 0.2]] })) as unknown as typeof fetch,
    });
    const bad = await short.embed({ model: "m", input: ["a", "b"] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("bad_response");

    const mixed = new OllamaProvider({
      fetch: (async () =>
        jsonResponse({ embeddings: [[0.1, 0.2], [0.3]] })) as unknown as typeof fetch,
    });
    const uneven = await mixed.embed({ model: "m", input: ["a", "b"] });
    expect(uneven.ok).toBe(false);
    if (!uneven.ok) expect(uneven.error.code).toBe("bad_response");
  });

  test("health returns the server version", async () => {
    const provider = new OllamaProvider({
      fetch: (async () => jsonResponse({ version: "0.9.0" })) as unknown as typeof fetch,
    });
    const health = await provider.health();
    expect(health).toEqual({ ok: true, value: { ok: true, version: "0.9.0" } });
  });
});

describe("toProviderError", () => {
  test("keeps ProviderError and wraps other errors", () => {
    const error = new ProviderError({ code: "timeout", message: "slow" });
    expect(toProviderError(error)).toBe(error);
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(toProviderError(abort).code).toBe("cancelled");
    const wrapped = toProviderError(new Error("boom"));
    expect(wrapped.code).toBe("unknown");
    expect(wrapped.detail).toBe("boom");
  });
});
