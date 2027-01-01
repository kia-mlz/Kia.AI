import { describe, expect, test } from "bun:test";
import {
  CloudProvider,
  ProviderError,
  type ProviderErrorCode,
  type StreamEvent,
} from "../src/index.ts";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sseResponse(events: unknown[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(": keep-alive\n"));
      controller.enqueue(encoder.encode("event: message\n"));
      for (const event of events)
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n"));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

describe("CloudProvider", () => {
  test("streams text, tool calls, and usage from the cloud gateway", async () => {
    const calls: string[] = [];
    let headers: Record<string, string> = {};
    let sent: Record<string, unknown> = {};
    const fetchStub = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      headers = (init?.headers ?? {}) as Record<string, string>;
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        { type: "text", delta: "Hel" },
        { type: "text", delta: "lo" },
        { type: "tool_call", call: { id: "c1", name: "read_file", arguments: { path: "a.txt" } } },
        { type: "done", finishReason: "stop", usage: { promptTokens: 12, completionTokens: 5 } },
      ]);
    }) as unknown as typeof fetch;
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test/",
      apiKey: "test-key",
      fetch: fetchStub,
    });
    const events = await collect(
      provider.stream({
        model: "kia-chat",
        messages: [
          { role: "user", content: "hi" },
          { role: "tool", content: "file body", toolCallId: "c1", name: "read_file" },
        ],
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            parameters: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
        temperature: 0.2,
        maxTokens: 256,
      }),
    );
    expect(calls).toEqual(["POST https://api.kia.test/v1/chat/stream"]);
    expect(headers.authorization).toBe("Bearer test-key");
    expect(headers["x-kia-request-id"]).toBeTruthy();
    expect(headers.accept).toBe("text/event-stream");
    expect(sent.stream).toBe(true);
    expect(sent.model).toBe("kia-chat");
    expect(sent.temperature).toBe(0.2);
    expect(sent.maxTokens).toBe(256);
    expect(sent.messages).toEqual([
      { role: "user", content: "hi" },
      { role: "tool", content: "file body", toolCallId: "c1", name: "read_file" },
    ]);
    expect((sent.tools as Array<{ name: string }>)[0]?.name).toBe("read_file");

    const text = events
      .filter((e): e is Extract<StreamEvent, { type: "text" }> => e.type === "text")
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Hello");
    expect(events.find((e) => e.type === "tool_call")).toEqual({
      type: "tool_call",
      call: { id: "c1", name: "read_file", arguments: { path: "a.txt" } },
    });
    expect(events.at(-1)).toEqual({
      type: "done",
      finishReason: "tool_calls",
      usage: { promptTokens: 12, completionTokens: 5 },
    });
  });

  test("chat returns the complete message with tool calls", async () => {
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () =>
        sseResponse([
          { type: "text", delta: "ok" },
          { type: "tool_call", call: { name: "list_files", arguments: { dir: "." } } },
          { type: "done", finishReason: "tool_calls" },
        ])) as unknown as typeof fetch,
    });
    const result = await provider.chat({ model: "kia-chat", messages: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.content).toBe("ok");
    expect(result.value.toolCalls?.[0]).toMatchObject({ name: "list_files" });
  });

  test("maps connection failure to provider_unavailable with a recovery hint", async () => {
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    const health = await provider.health();
    expect(health.ok).toBe(false);
    if (!health.ok) {
      expect(health.error.code).toBe("provider_unavailable");
      expect(health.error.retryable).toBe(true);
      expect(health.error.recovery).toContain("kia doctor");
    }
  });

  test("maps HTTP status codes to stable error codes", async () => {
    const cases: Array<[number, ProviderErrorCode]> = [
      [401, "unauthorized"],
      [403, "unauthorized"],
      [402, "quota_exceeded"],
      [404, "model_not_found"],
      [429, "rate_limited"],
      [400, "invalid_request"],
      [500, "provider_unavailable"],
      [503, "provider_unavailable"],
    ];
    for (const [status, code] of cases) {
      const provider = new CloudProvider({
        baseUrl: "https://api.kia.test",
        fetch: (async () => jsonResponse({ error: "nope" }, status)) as unknown as typeof fetch,
      });
      const result = await provider.chat({ model: "kia-chat", messages: [] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe(code);
    }
  });

  test("maps an in-stream error event to an error event", async () => {
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () =>
        sseResponse([
          { type: "error", code: "model_not_found", message: "unknown model" },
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
    const provider = new CloudProvider({ baseUrl: "https://api.kia.test", fetch: fetchStub });
    const controller = new AbortController();
    const pending = collect(
      provider.stream({ model: "m", messages: [], signal: controller.signal }),
    );
    controller.abort();
    const events = await pending;
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") expect(events[0].error.code).toBe("cancelled");
  });

  test("lists remote models with their capabilities", async () => {
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async (input: string | URL | Request) => {
        expect(String(input)).toBe("https://api.kia.test/v1/models");
        return jsonResponse({
          models: [
            {
              id: "kia-chat",
              family: "qwen2",
              parameterSize: "7.6B",
              contextWindow: 32768,
              supportsTools: true,
              supportsVision: false,
              supportsEmbedding: false,
              supportsStreaming: true,
            },
            { id: "kia-embed", supportsEmbedding: true },
          ],
        });
      }) as unknown as typeof fetch,
    });
    const result = await provider.listModels();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]).toMatchObject({
      id: "kia-chat",
      provider: "cloud",
      family: "qwen2",
      parameterSize: "7.6B",
      contextWindow: 32768,
      supportsTools: true,
      supportsVision: false,
      supportsEmbedding: false,
      supportsStreaming: true,
    });
    expect(result.value[1]?.supportsEmbedding).toBe(true);
  });

  test("embeds through /v1/embeddings and validates the answer", async () => {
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
    const provider = new CloudProvider({ baseUrl: "https://api.kia.test", fetch: fetchStub });
    const result = await provider.embed({ model: "kia-embed", input: ["one", "two"] });
    expect(result).toEqual({
      ok: true,
      value: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
    });
    expect(calls).toEqual(["POST https://api.kia.test/v1/embeddings"]);
    expect(sent).toEqual({ model: "kia-embed", input: ["one", "two"] });
    expect(await provider.embed({ model: "kia-embed", input: [] })).toEqual({
      ok: true,
      value: [],
    });
    expect(calls).toHaveLength(1);
  });

  test("embed maps a missing model and a bad answer to provider errors", async () => {
    const missing = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () =>
        jsonResponse({ error: "model not found" }, 404)) as unknown as typeof fetch,
    });
    const notFound = await missing.embed({ model: "missing", input: ["x"] });
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.error.code).toBe("model_not_found");

    const short = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () => jsonResponse({ embeddings: [[0.1, 0.2]] })) as unknown as typeof fetch,
    });
    const bad = await short.embed({ model: "m", input: ["a", "b"] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("bad_response");

    const mixed = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () =>
        jsonResponse({ embeddings: [[0.1, 0.2], [0.3]] })) as unknown as typeof fetch,
    });
    const uneven = await mixed.embed({ model: "m", input: ["a", "b"] });
    expect(uneven.ok).toBe(false);
    if (!uneven.ok) expect(uneven.error.code).toBe("bad_response");
  });

  test("health returns the service version", async () => {
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async () => jsonResponse({ ok: true, version: "0.1.0" })) as unknown as typeof fetch,
    });
    const health = await provider.health();
    expect(health).toEqual({ ok: true, value: { ok: true, version: "0.1.0" } });
  });

  test("sends no Authorization header when no key is set", async () => {
    let headers: Record<string, string> = {};
    const provider = new CloudProvider({
      baseUrl: "https://api.kia.test",
      fetch: (async (_input: string | URL | Request, init?: RequestInit) => {
        headers = (init?.headers ?? {}) as Record<string, string>;
        return jsonResponse({ ok: true });
      }) as unknown as typeof fetch,
    });
    await provider.health();
    expect(headers.authorization).toBeUndefined();
  });
});

describe("ProviderError", () => {
  test("new cloud error codes have recovery hints", () => {
    const unauthorized = new ProviderError({ code: "unauthorized", message: "no" });
    expect(unauthorized.recovery.length).toBeGreaterThan(0);
    expect(unauthorized.retryable).toBe(false);
    const quota = new ProviderError({ code: "quota_exceeded", message: "full" });
    expect(quota.recovery.length).toBeGreaterThan(0);
  });
});
