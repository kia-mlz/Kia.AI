import { describe, expect, test } from "bun:test";
import { CloudProvider, FakeProvider, type ModelInfo, ProviderError } from "@kia/providers";
import { KiaDatabase, UsageStore } from "@kia/storage";
import { DevEchoProvider } from "../src/dev-echo.ts";
import { createGateway, type GatewayOptions } from "../src/gateway.ts";

function setup(overrides: Partial<GatewayOptions> = {}) {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  const usage = new UsageStore(database);
  const provider =
    overrides.provider ??
    new FakeProvider(
      [
        { text: "Hello from the gateway." },
        {
          toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }],
        },
      ],
      {
        models: [
          {
            id: "kia-chat",
            provider: "fake",
            contextWindow: 32768,
            supportsTools: true,
            supportsVision: false,
            supportsEmbedding: false,
            supportsStreaming: true,
          },
          {
            id: "kia-embed",
            provider: "fake",
            contextWindow: 512,
            supportsTools: false,
            supportsVision: false,
            supportsEmbedding: true,
            supportsStreaming: false,
          },
        ],
      },
    );
  const gateway = createGateway({
    keys: new Map([
      ["key-a", "tenant-a"],
      ["key-b", "tenant-b"],
    ]),
    provider,
    usage,
    version: "test",
    ...overrides,
  });
  return { database, usage, provider, gateway };
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://gateway.test${path}`, init);
}

function postJson(path: string, body: unknown, key = "key-a"): Request {
  return request(path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
}

async function readSse(response: Response): Promise<unknown[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((payload) => payload !== "[DONE]")
    .map((payload) => JSON.parse(payload) as unknown);
}

describe("cloud gateway v1", () => {
  test("health works without a key; other endpoints need a valid key", async () => {
    const { gateway } = setup();
    const health = await gateway.fetch(request("/v1/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, version: "test", contract: "v1" });

    const none = await gateway.fetch(request("/v1/models"));
    expect(none.status).toBe(401);
    expect(none.headers.get("x-kia-request-id")).toBeTruthy();
    expect(await none.json()).toMatchObject({ error: { code: "unauthorized" } });

    const wrong = await gateway.fetch(
      request("/v1/models", { headers: { authorization: "Bearer nope" } }),
    );
    expect(wrong.status).toBe(401);
  });

  test("lists models offered by the backend", async () => {
    const { gateway } = setup();
    const response = await gateway.fetch(
      request("/v1/models", { headers: { authorization: "Bearer key-a" } }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { models: ModelInfo[] };
    expect(body.models.map((model) => model.id)).toEqual(["kia-chat", "kia-embed"]);
    expect(body.models[0]?.supportsTools).toBe(true);
  });

  test("streams text, tool calls, done, usage and records one usage event", async () => {
    const { gateway, usage } = setup();
    const response = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const raw = await response.text();
    expect(raw).toContain("data: [DONE]");
    const events = await readSse(new Response(raw));
    const text = events
      .filter((e): e is { type: "text"; delta: string } => {
        return typeof e === "object" && e !== null && (e as { type?: string }).type === "text";
      })
      .map((e) => e.delta)
      .join("");
    expect(text).toBe("Hello from the gateway.");
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "stop" });

    const eventsForTenant = usage.list("tenant-a");
    expect(eventsForTenant).toHaveLength(1);
    expect(eventsForTenant[0]).toMatchObject({
      tenantId: "tenant-a",
      endpoint: "chat.stream",
      model: "kia-chat",
    });
    expect(eventsForTenant[0]?.promptTokens).toBeGreaterThan(0);
    expect(usage.list("tenant-b")).toHaveLength(0);
  });

  test("emits tool_call events without executing anything", async () => {
    const { gateway } = setup();
    const first = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "a" }],
      }),
    );
    await first.text();
    const second = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "b" }],
      }),
    );
    const events = await readSse(second);
    expect(events).toContainEqual({
      type: "tool_call",
      call: { id: "c1", name: "read_file", arguments: { path: "a.txt" } },
    });
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "tool_calls" });
  });

  test("rejects invalid bodies and unknown or wrong models with clear codes", async () => {
    const { gateway } = setup();
    const badJson = await gateway.fetch(
      request("/v1/chat/stream", {
        method: "POST",
        headers: { authorization: "Bearer key-a", "content-type": "application/json" },
        body: "{nope",
      }),
    );
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: { code: "invalid_request" } });

    const noMessages = await gateway.fetch(
      postJson("/v1/chat/stream", { model: "kia-chat", messages: [] }),
    );
    expect(noMessages.status).toBe(400);

    const badTool = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "x" }],
        tools: [{ name: "t" }],
      }),
    );
    expect(badTool.status).toBe(400);

    const unknown = await gateway.fetch(
      postJson("/v1/chat/stream", { model: "missing", messages: [{ role: "user", content: "x" }] }),
    );
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: "model_not_found" } });

    const embedModelForChat = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-embed",
        messages: [{ role: "user", content: "x" }],
      }),
    );
    expect(embedModelForChat.status).toBe(400);

    const chatModelForEmbed = await gateway.fetch(
      postJson("/v1/embeddings", { model: "kia-chat", input: ["x"] }),
    );
    expect(chatModelForEmbed.status).toBe(400);

    const tooMany = await gateway.fetch(
      postJson("/v1/embeddings", {
        model: "kia-embed",
        input: Array.from({ length: 65 }, (_, i) => `text ${i}`),
      }),
    );
    expect(tooMany.status).toBe(400);
  });

  test("embeds texts and records usage", async () => {
    const { gateway, usage } = setup();
    const response = await gateway.fetch(
      postJson("/v1/embeddings", { model: "kia-embed", input: ["one", "two"] }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      embeddings: number[][];
      model: string;
      dimensions: number;
    };
    expect(body.model).toBe("kia-embed");
    expect(body.embeddings).toHaveLength(2);
    expect(body.dimensions).toBeGreaterThan(0);
    const events = usage.list("tenant-a");
    expect(events).toHaveLength(1);
    expect(events[0]?.endpoint).toBe("embeddings");
  });

  test("enforces the monthly token quota per tenant", async () => {
    const { gateway, usage } = setup({ limits: { monthlyTokenQuota: 10 } });
    usage.record({
      tenantId: "tenant-a",
      requestId: "seed",
      endpoint: "chat.stream",
      model: "kia-chat",
      promptTokens: 12,
    });
    const blocked = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "x" }],
      }),
    );
    expect(blocked.status).toBe(402);
    expect(await blocked.json()).toMatchObject({ error: { code: "quota_exceeded" } });

    const otherTenant = await gateway.fetch(
      postJson(
        "/v1/chat/stream",
        { model: "kia-chat", messages: [{ role: "user", content: "x" }] },
        "key-b",
      ),
    );
    expect(otherTenant.status).toBe(200);
    await otherTenant.text();
  });

  test("rate limits per tenant and resets after the window", async () => {
    let clock = 1_000_000;
    const { gateway } = setup({ limits: { requestsPerMinute: 2 }, now: () => clock });
    const call = () =>
      gateway.fetch(request("/v1/models", { headers: { authorization: "Bearer key-a" } }));
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const limited = await call();
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: { code: "rate_limited" } });
    const otherTenant = await gateway.fetch(
      request("/v1/models", { headers: { authorization: "Bearer key-b" } }),
    );
    expect(otherTenant.status).toBe(200);
    clock += 60_000;
    expect((await call()).status).toBe(200);
  });

  test("a CloudProvider client works against the gateway (contract match)", async () => {
    const { gateway, usage } = setup();
    const fetchViaGateway = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(String(input), {
        method: init?.method,
        headers: init?.headers,
        body: init?.body,
        signal: init?.signal,
      });
      return gateway.fetch(req);
    }) as unknown as typeof fetch;
    const client = new CloudProvider({
      baseUrl: "http://gateway.test",
      apiKey: "key-a",
      fetch: fetchViaGateway,
    });

    const health = await client.health();
    expect(health).toEqual({ ok: true, value: { ok: true, version: "test" } });

    const models = await client.listModels();
    expect(models.ok).toBe(true);
    if (models.ok) expect(models.value.map((model) => model.id)).toContain("kia-chat");

    const chat = await client.chat({
      model: "kia-chat",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(chat.ok).toBe(true);
    if (chat.ok) expect(chat.value.content).toBe("Hello from the gateway.");

    const embedded = await client.embed({ model: "kia-embed", input: ["سلام", "hello"] });
    expect(embedded.ok).toBe(true);
    if (embedded.ok) expect(embedded.value).toHaveLength(2);

    const denied = new CloudProvider({
      baseUrl: "http://gateway.test",
      apiKey: "wrong",
      fetch: fetchViaGateway,
    });
    const failed = await denied.chat({
      model: "kia-chat",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("unauthorized");

    const missing = await client.chat({
      model: "nope",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe("model_not_found");
    expect(usage.list("tenant-a").length).toBeGreaterThanOrEqual(1);
  });

  test("returns 502-style provider errors from the stream as an error event", async () => {
    const { gateway } = setup({
      provider: new FakeProvider(
        [{ fail: new ProviderError({ code: "rate_limited", message: "slow" }) }],
        {
          models: [
            {
              id: "kia-chat",
              provider: "fake",
              supportsTools: true,
              supportsVision: false,
              supportsEmbedding: false,
              supportsStreaming: true,
            },
          ],
        },
      ),
    });
    const response = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "kia-chat",
        messages: [{ role: "user", content: "x" }],
      }),
    );
    const events = await readSse(response);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", code: "rate_limited" });
  });

  test("dev-echo backend marks its answers and never pretends to be a model", async () => {
    const { gateway } = setup({ provider: new DevEchoProvider() });
    const response = await gateway.fetch(
      postJson("/v1/chat/stream", {
        model: "dev-echo-chat",
        messages: [{ role: "user", content: "ping" }],
      }),
    );
    const events = await readSse(response);
    const text = events
      .filter((e): e is { type: "text"; delta: string } => {
        return typeof e === "object" && e !== null && (e as { type?: string }).type === "text";
      })
      .map((e) => e.delta)
      .join("");
    expect(text).toContain("[dev-echo]");
    expect(text).toContain("No model is running on this gateway.");
    expect(text).toContain("ping");
  });
});
