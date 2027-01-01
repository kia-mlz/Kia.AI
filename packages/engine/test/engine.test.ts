import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HardwareInfo } from "@kia/models";
import type { StreamEvent } from "@kia/providers";
import { EngineManager } from "../src/manager.ts";
import { NativeProvider } from "../src/native.ts";

const hardware: HardwareInfo = {
  platform: "darwin",
  arch: "arm64",
  cpuModel: "Apple M3",
  cpuCount: 10,
  totalMemoryBytes: 16 * 1024 ** 3,
  freeMemoryBytes: 8 * 1024 ** 3,
  availableDiskBytes: 200 * 1024 ** 3,
};

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "kia-engine-"));
  mkdirSync(join(home, "models"), { recursive: true });
  writeFileSync(join(home, "models", "qwen2.5-0.5b-instruct-q4_k_m.gguf"), "fake gguf");
  writeFileSync(join(home, "models", "nomic-embed-text-v1.5.Q4_K_M.gguf"), "fake embed");
  return home;
}

describe("EngineManager", () => {
  test("pull needs consent and an unknown model is rejected", async () => {
    const home = makeHome();
    try {
      let called = false;
      const manager = new EngineManager({
        home,
        hardware,
        fetch: (async () => {
          called = true;
          return new Response("no");
        }) as unknown as typeof fetch,
      });
      const refused = await manager.pullModel("nomic-embed-text-v1.5", { confirmed: false });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe("consent_required");
      expect(called).toBe(false);
      const unknown = await manager.pullModel("nope", { confirmed: true });
      expect(unknown.ok).toBe(false);
      if (!unknown.ok) expect(unknown.error.code).toBe("unknown_model");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("pull streams a model file and reports progress", async () => {
    const home = mkdtempSync(join(tmpdir(), "kia-engine-"));
    try {
      let requested = "";
      const manager = new EngineManager({
        home,
        hardware,
        fetch: (async (input: string | URL | Request) => {
          requested = String(input);
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { "content-length": "4" },
          });
        }) as unknown as typeof fetch,
      });
      const progress: number[] = [];
      const result = await manager.pullModel("nomic-embed-text-v1.5", {
        confirmed: true,
        onProgress: (item) => progress.push(item.completedBytes ?? 0),
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.model).toBe("nomic-embed-text-v1.5");
        expect(existsSync(result.path)).toBe(true);
      }
      expect(requested).toContain("nomic-embed-text-v1.5.Q4_K_M.gguf");
      expect(progress.at(-1)).toBe(4);
      expect(manager.installedModels().map((item) => item.spec.id)).toEqual([
        "nomic-embed-text-v1.5",
      ]);
      const removed = await manager.removeModel("nomic-embed-text-v1.5", { confirmed: false });
      expect(removed.ok).toBe(false);
      if (!removed.ok) expect(removed.error.code).toBe("consent_required");
      const done = await manager.removeModel("nomic-embed-text-v1.5", { confirmed: true });
      expect(done.ok).toBe(true);
      expect(manager.installedModels()).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("pull refuses a model that does not fit memory and runtime install needs consent", async () => {
    const home = mkdtempSync(join(tmpdir(), "kia-engine-"));
    try {
      const low = new EngineManager({
        home,
        hardware: { ...hardware, totalMemoryBytes: 4 * 1024 ** 3 },
        fetch: (async () => new Response("no")) as unknown as typeof fetch,
      });
      const result = await low.pullModel("qwen2.5-3b-instruct", { confirmed: true });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("incompatible");
      const runtime = await low.installRuntime({ confirmed: false });
      expect(runtime.ok).toBe(false);
      if (!runtime.ok) expect(runtime.error.code).toBe("consent_required");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("NativeProvider against an OpenAI-compatible server", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = "";

  beforeAll(() => {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/v1/chat/completions") {
          const body = (await request.json()) as {
            messages?: Array<{ role?: string; content?: string }>;
          };
          const last = body.messages?.at(-1);
          const wantsTool =
            last?.role === "user" &&
            typeof last.content === "string" &&
            last.content.includes("list");
          const encoder = new TextEncoder();
          const chunks = wantsTool
            ? [
                JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [
                          {
                            index: 0,
                            id: "call_1",
                            function: { name: "list_directory", arguments: '{"path":' },
                          },
                        ],
                      },
                    },
                  ],
                }),
                JSON.stringify({
                  choices: [
                    {
                      delta: {
                        tool_calls: [{ index: 0, function: { arguments: '"."}' } }],
                      },
                      finish_reason: "tool_calls",
                    },
                  ],
                  usage: { prompt_tokens: 10, completion_tokens: 5 },
                }),
              ]
            : [
                JSON.stringify({ choices: [{ delta: { content: "سلام " } }] }),
                JSON.stringify({
                  choices: [{ delta: { content: "دنیا" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 4, completion_tokens: 2 },
                }),
              ];
          const stream = new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${chunk}\n\n`));
              controller.enqueue(encoder.encode("data: [DONE]\n\n"));
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/event-stream" } });
        }
        if (url.pathname === "/v1/embeddings") {
          const body = (await request.json()) as { input: string[] };
          return Response.json({
            data: body.input.map((_, index) => ({ index, embedding: [0.5, 0.25, index] })),
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  test("streams text, parses tool calls, and reports usage", async () => {
    const home = makeHome();
    try {
      const provider = new NativeProvider({ home, baseUrl });
      const events: StreamEvent[] = [];
      for await (const event of provider.stream({
        model: "qwen2.5-0.5b-instruct",
        messages: [{ role: "user", content: "hi" }],
      })) {
        events.push(event);
      }
      const text = events
        .filter((event): event is Extract<StreamEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.delta)
        .join("");
      expect(text).toBe("سلام دنیا");
      const done = events.find((event) => event.type === "done");
      expect(done && done.type === "done" ? done.finishReason : "").toBe("stop");
      expect(done && done.type === "done" ? done.usage?.completionTokens : 0).toBe(2);

      const tools: StreamEvent[] = [];
      for await (const event of provider.stream({
        model: "qwen2.5-0.5b-instruct",
        messages: [{ role: "user", content: "please list files" }],
        tools: [
          {
            name: "list_directory",
            description: "List a folder",
            parameters: { type: "object", properties: {} },
          },
        ],
      })) {
        tools.push(event);
      }
      const call = tools.find((event) => event.type === "tool_call");
      expect(call && call.type === "tool_call" ? call.call.name : "").toBe("list_directory");
      expect(call && call.type === "tool_call" ? call.call.arguments : {}).toEqual({ path: "." });
      const toolDone = tools.find((event) => event.type === "done");
      expect(toolDone && toolDone.type === "done" ? toolDone.finishReason : "").toBe("tool_calls");
      await provider.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("embeds text with the embedding alias, lists models, and reports missing models", async () => {
    const home = makeHome();
    try {
      const provider = new NativeProvider({ home, baseUrl });
      const embedded = await provider.embed({ model: "nomic-embed-text", input: ["a", "b"] });
      expect(embedded.ok).toBe(true);
      if (embedded.ok) {
        expect(embedded.value).toEqual([
          [0.5, 0.25, 0],
          [0.5, 0.25, 1],
        ]);
      }
      const listed = await provider.listModels();
      expect(listed.ok).toBe(true);
      if (listed.ok)
        expect(listed.value.map((item) => item.provider)).toEqual(["native", "native"]);
      const missing = await provider.chat({
        model: "not-installed",
        messages: [{ role: "user", content: "hi" }],
      });
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe("model_not_found");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
