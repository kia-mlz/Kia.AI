import { describe, expect, test } from "bun:test";
import { FakeProvider, type ModelInfo } from "@kia/providers";
import {
  estimateModelMemory,
  fitModel,
  formatBytes,
  type HardwareInfo,
  ManagerError,
  ModelManager,
  memoryBudget,
  PROFILES,
  parseParameterBillions,
} from "../src/index.ts";

const GIB = 1024 ** 3;

const m3: HardwareInfo = {
  platform: "darwin",
  arch: "arm64",
  cpuModel: "Apple M3",
  cpuCount: 8,
  totalMemoryBytes: 16 * GIB,
  freeMemoryBytes: 10 * GIB,
  availableDiskBytes: 300 * GIB,
};

function fakeModel(id: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    provider: "fake",
    parameterSize: "7.6B",
    sizeBytes: 4.7e9,
    contextWindow: 32768,
    supportsTools: true,
    supportsVision: false,
    supportsEmbedding: false,
    supportsStreaming: true,
    ...overrides,
  };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function ndjson(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(`${line}\n`));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

describe("profiles and fit", () => {
  test("memory budget leaves room for the OS and follows the profile share", () => {
    // 16 GB: low and balanced reserve 6 GB, high reserves 4 GB.
    expect(memoryBudget(16 * GIB, "low")).toBe(Math.floor(10 * GIB * 0.5));
    expect(memoryBudget(16 * GIB, "balanced")).toBe(Math.floor(10 * GIB * 0.6));
    expect(memoryBudget(16 * GIB, "high")).toBe(Math.floor(12 * GIB * 0.75));
    // A machine below the reserve gets no budget, never a negative one.
    expect(memoryBudget(4 * GIB, "balanced")).toBe(0);
    expect(PROFILES.balanced.maxModelFraction).toBeLessThanOrEqual(1);
  });

  test("parameter size parsing handles B, M, and missing text", () => {
    expect(parseParameterBillions("7.6B")).toBe(7.6);
    expect(parseParameterBillions("270M")).toBeCloseTo(0.27, 5);
    expect(parseParameterBillions("llama 3.2 3B")).toBe(3);
    expect(parseParameterBillions(undefined)).toBeUndefined();
    expect(parseParameterBillions("unknown")).toBeUndefined();
  });

  test("estimate grows with weights and context", () => {
    const small = estimateModelMemory(
      fakeModel("m", { parameterSize: "1.5B", sizeBytes: 1.2e9 }),
      2048,
    );
    const big = estimateModelMemory(fakeModel("m", { parameterSize: "14B", sizeBytes: 9e9 }), 2048);
    expect(small).toBeGreaterThan(1.2e9);
    expect(big).toBeGreaterThan(small);
    const long = estimateModelMemory(fakeModel("m"), 8192);
    const short = estimateModelMemory(fakeModel("m"), 1024);
    expect(long).toBeGreaterThan(short);
  });

  test("a 7-8B model fits balanced on 16 GB; a 32B model does not", () => {
    const sevenB = fitModel(fakeModel("qwen2.5-coder:7b"), m3.totalMemoryBytes, "balanced");
    expect(sevenB.status).toBe("good");
    expect(sevenB.reasons[0]).toContain("Fits");
    const thirtyTwoB = fitModel(
      fakeModel("qwen2.5-coder:32b", { parameterSize: "32B", sizeBytes: 20e9 }),
      m3.totalMemoryBytes,
      "balanced",
    );
    expect(thirtyTwoB.status).toBe("no");
    expect(thirtyTwoB.reasons[0]).toContain("budget");
  });

  test("a model near the budget is tight, and a small machine refuses everything", () => {
    const budget = memoryBudget(16 * GIB, "balanced");
    const params = 7;
    const sizeFor = (fraction: number) => Math.floor((budget * fraction - 4096 * 32 * 1024) / 1.15);
    const tightModel = fakeModel("tight", {
      parameterSize: `${params}B`,
      sizeBytes: sizeFor(0.95),
    });
    expect(fitModel(tightModel, 16 * GIB, "balanced").status).toBe("tight");
    const tiny = fitModel(fakeModel("anything"), 4 * GIB, "balanced");
    expect(tiny.status).toBe("no");
    expect(tiny.budgetBytes).toBe(0);
  });

  test("formatBytes prints readable sizes", () => {
    expect(formatBytes(5 * GIB)).toBe("5.0 GB");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(Number.NaN)).toBe("?");
  });
});

describe("ModelManager", () => {
  test("report lists installed models with fit against detected hardware", async () => {
    const provider = new FakeProvider([], {
      models: [
        fakeModel("llama3.2:3b", { parameterSize: "3B", sizeBytes: 2e9 }),
        fakeModel("big:70b", { parameterSize: "70B", sizeBytes: 40e9 }),
      ],
    });
    const manager = new ModelManager({ provider, hardware: m3, profile: "balanced" });
    const report = await manager.report();
    expect(report.ok).toBe(true);
    if (!report.ok) return;
    expect(report.models.map((m) => `${m.model.id}:${m.fit.status}`)).toEqual([
      "llama3.2:3b:good",
      "big:70b:no",
    ]);
    expect(report.hardware.totalMemoryBytes).toBe(16 * GIB);
    expect(report.profile).toBe("balanced");
  });

  test("report maps a provider failure to provider_error", async () => {
    const provider = new FakeProvider([], { healthy: false });
    const manager = new ModelManager({ provider, hardware: m3 });
    const report = await manager.report();
    expect(report.ok).toBe(false);
    if (!report.ok) expect(report.error.code).toBe("provider_error");
  });

  test("pull refuses to run without explicit consent", async () => {
    const provider = new FakeProvider([]);
    let called = false;
    const manager = new ModelManager({
      provider,
      hardware: m3,
      fetch: (async () => {
        called = true;
        return ndjson([]);
      }) as unknown as typeof fetch,
    });
    const result = await manager.pull("llama3.2:3b", { confirmed: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("consent_required");
    expect(called).toBe(false);
  });

  test("pull rejects a bad model name", async () => {
    const manager = new ModelManager({ provider: new FakeProvider([]), hardware: m3 });
    for (const name of ["", "../evil", "a b", "a;b", "-x"]) {
      const result = await manager.pull(name, { confirmed: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("invalid_name");
    }
  });

  test("pull streams progress and completes", async () => {
    const provider = new FakeProvider([], {
      models: [fakeModel("llama3.2:3b", { parameterSize: "3B", sizeBytes: 2e9 })],
    });
    let sent: { url: string; body: Record<string, unknown> } | undefined;
    const manager = new ModelManager({
      provider,
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        sent = {
          url: String(input),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return ndjson([
          JSON.stringify({ status: "pulling manifest" }),
          JSON.stringify({ status: "downloading", total: 200, completed: 100 }),
          JSON.stringify({ status: "downloading", total: 200, completed: 200 }),
          JSON.stringify({ status: "success" }),
        ]);
      }) as unknown as typeof fetch,
    });
    const progress: Array<[string, number | undefined, number | undefined]> = [];
    const result = await manager.pull("llama3.2:3b", {
      confirmed: true,
      onProgress: (p) => progress.push([p.status, p.completedBytes, p.totalBytes]),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual({ model: "llama3.2:3b", status: "completed" });
    expect(sent?.url).toBe("http://127.0.0.1:11434/api/pull");
    expect(sent?.body).toEqual({ name: "llama3.2:3b", stream: true });
    expect(progress).toEqual([
      ["pulling manifest", undefined, undefined],
      ["downloading", 100, 200],
      ["downloading", 200, 200],
      ["success", undefined, undefined],
    ]);
  });

  test("pull refuses a model that does not fit the profile", async () => {
    const provider = new FakeProvider([], {
      models: [fakeModel("huge:70b", { parameterSize: "70B", sizeBytes: 40e9 })],
    });
    let called = false;
    const manager = new ModelManager({
      provider,
      hardware: m3,
      profile: "low",
      fetch: (async () => {
        called = true;
        return ndjson([]);
      }) as unknown as typeof fetch,
    });
    const result = await manager.pull("huge:70b", { confirmed: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("incompatible");
    expect(called).toBe(false);
  });

  test("pull refuses when disk space is too small", async () => {
    const provider = new FakeProvider([], {
      models: [fakeModel("llama3.2:3b", { sizeBytes: 2e9 })],
    });
    const manager = new ModelManager({
      provider,
      hardware: { ...m3, availableDiskBytes: 1 * GIB },
      fetch: (async () => ndjson([])) as unknown as typeof fetch,
    });
    const result = await manager.pull("llama3.2:3b", { confirmed: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("insufficient_disk");
  });

  test("pull maps an error line, a server failure, and a dead server", async () => {
    const provider = new FakeProvider([]);
    const errorLine = new ModelManager({
      provider,
      hardware: m3,
      fetch: (async () =>
        ndjson([
          JSON.stringify({ error: "pull model manifest: file does not exist" }),
        ])) as unknown as typeof fetch,
    });
    const first = await errorLine.pull("nope:1b", { confirmed: true });
    expect(first.ok).toBe(false);
    if (!first.ok) {
      expect(first.error.code).toBe("provider_error");
      expect(first.error.recovery).toContain("file does not exist");
    }
    const dead = new ModelManager({
      provider,
      hardware: m3,
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    const second = await dead.pull("llama3.2:3b", { confirmed: true });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toBeInstanceOf(ManagerError);
  });

  test("loaded lists models in memory from /api/ps", async () => {
    const urls: string[] = [];
    const manager = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        urls.push(`${init?.method ?? "GET"} ${String(input)}`);
        return json({
          models: [
            {
              name: "llama3.2:3b",
              size: 4_000_000_000,
              size_vram: 3_000_000_000,
              expires_at: "2027-01-01T13:00:00Z",
            },
            { model: "nomic-embed-text" },
            { name: 42 },
          ],
        });
      }) as unknown as typeof fetch,
    });
    const result = await manager.loaded();
    expect(urls).toEqual(["GET http://127.0.0.1:11434/api/ps"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.models).toEqual([
      {
        model: "llama3.2:3b",
        sizeBytes: 4_000_000_000,
        sizeVramBytes: 3_000_000_000,
        expiresAt: "2027-01-01T13:00:00Z",
      },
      { model: "nomic-embed-text" },
    ]);
  });

  test("loaded maps a wrong answer and a dead server to provider_error", async () => {
    const bad = new ModelManager({
      provider: new FakeProvider([]),
      fetch: (async () => json({ models: "nope" })) as unknown as typeof fetch,
    });
    const invalid = await bad.loaded();
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.error.code).toBe("provider_error");
    const dead = new ModelManager({
      provider: new FakeProvider([]),
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    const down = await dead.loaded();
    expect(down.ok).toBe(false);
    if (!down.ok) expect(down.error.recovery).toContain("Start Ollama");
  });

  test("load rejects a bad model name and a bad keep-alive value before any request", async () => {
    let called = false;
    const manager = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async () => {
        called = true;
        return json({});
      }) as unknown as typeof fetch,
    });
    const badName = await manager.load("../evil");
    expect(badName.ok).toBe(false);
    if (!badName.ok) expect(badName.error.code).toBe("invalid_name");
    const badKeepAlive = await manager.load("llama3.2:3b", { keepAlive: "forever; rm" });
    expect(badKeepAlive.ok).toBe(false);
    if (!badKeepAlive.ok) expect(badKeepAlive.error.code).toBe("invalid_name");
    expect(called).toBe(false);
  });

  test("load sends /api/generate and reports measured memory from /api/ps", async () => {
    const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    const manager = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/generate")) {
          bodies.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
          return json({ done: true, response: "" });
        }
        return json({ models: [{ name: "llama3.2:3b", size: 2_500_000_000 }] });
      }) as unknown as typeof fetch,
    });
    const result = await manager.load("llama3.2:3b", { keepAlive: "10m" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.model).toBe("llama3.2:3b");
    expect(result.loaded.sizeBytes).toBe(2_500_000_000);
    expect(bodies).toEqual([
      {
        url: "http://127.0.0.1:11434/api/generate",
        body: { model: "llama3.2:3b", prompt: "", keep_alive: "10m", stream: false },
      },
    ]);

    const defaults = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith("/api/generate")) {
          bodies.push({
            url: String(input),
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          });
          return json({ done: true, response: "" });
        }
        return json({ models: [{ name: "llama3.2:3b", size: 2_500_000_000 }] });
      }) as unknown as typeof fetch,
    });
    await defaults.load("llama3.2:3b");
    expect(bodies[1]?.body.keep_alive).toBe("5m");
  });

  test("load maps a missing model and a model that is not listed after load", async () => {
    const missing = new ModelManager({
      provider: new FakeProvider([]),
      fetch: (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch,
    });
    const notFound = await missing.load("missing:1b");
    expect(notFound.ok).toBe(false);
    if (!notFound.ok) expect(notFound.error.code).toBe("model_not_found");

    const silent = new ModelManager({
      provider: new FakeProvider([]),
      fetch: (async (input: string | URL | Request) => {
        if (String(input).endsWith("/api/generate")) return json({ done: true });
        return json({ models: [] });
      }) as unknown as typeof fetch,
    });
    const unlisted = await silent.load("llama3.2:3b");
    expect(unlisted.ok).toBe(false);
    if (!unlisted.ok) expect(unlisted.error.code).toBe("provider_error");
  });

  test("unload sends keep_alive 0 and rejects a bad name", async () => {
    let sent:
      | { url: string; method: string | undefined; body: Record<string, unknown> }
      | undefined;
    const manager = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        sent = {
          url: String(input),
          method: init?.method,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return json({ done: true, response: "" });
      }) as unknown as typeof fetch,
    });
    const result = await manager.unload("llama3.2:3b");
    expect(result).toEqual({ ok: true, model: "llama3.2:3b" });
    expect(sent).toEqual({
      url: "http://127.0.0.1:11434/api/generate",
      method: "POST",
      body: { model: "llama3.2:3b", prompt: "", keep_alive: 0, stream: false },
    });
    const bad = await manager.unload("a b");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("invalid_name");
  });

  test("remove needs confirmation and calls /api/delete with the name", async () => {
    const provider = new FakeProvider([]);
    let sent:
      | { method: string | undefined; url: string; body: Record<string, unknown> }
      | undefined;
    const manager = new ModelManager({
      provider,
      hardware: m3,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        sent = {
          method: init?.method,
          url: String(input),
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        };
        return new Response("", { status: 200 });
      }) as unknown as typeof fetch,
    });
    const refused = await manager.remove("llama3.2:3b", { confirmed: false });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe("consent_required");
    expect(sent).toBeUndefined();
    const removed = await manager.remove("llama3.2:3b", { confirmed: true });
    expect(removed).toEqual({ ok: true, value: { model: "llama3.2:3b" } });
    expect(sent).toEqual({
      method: "DELETE",
      url: "http://127.0.0.1:11434/api/delete",
      body: { name: "llama3.2:3b" },
    });
  });

  test("remove maps 404 to model_not_found", async () => {
    const manager = new ModelManager({
      provider: new FakeProvider([]),
      hardware: m3,
      fetch: (async () => new Response("not found", { status: 404 })) as unknown as typeof fetch,
    });
    const result = await manager.remove("missing:1b", { confirmed: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("model_not_found");
  });
});
