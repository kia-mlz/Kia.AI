import { describe, expect, test } from "bun:test";
import {
  FakeProvider,
  fakeHashedVector,
  ProviderError,
  type StreamEvent,
  toProviderError,
} from "../src/index.ts";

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
