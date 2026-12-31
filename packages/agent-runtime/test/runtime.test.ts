import { describe, expect, test } from "bun:test";
import { FakeProvider, ProviderError, type ToolSpec } from "@kia/providers";
import {
  type AgentEvent,
  AgentRuntime,
  canTransition,
  type PermissionGate,
  type ToolInvoker,
  type ToolOutcome,
} from "../src/index.ts";

const readSpec: ToolSpec = {
  name: "read_file",
  description: "Read a file",
  parameters: { type: "object", properties: { path: { type: "string" } } },
};

interface RecordingTools extends ToolInvoker {
  calls: Array<{ name: string; approved: boolean }>;
}

function toolsWith(
  handler: (name: string, approved: boolean) => ToolOutcome | Promise<ToolOutcome>,
): RecordingTools {
  const calls: Array<{ name: string; approved: boolean }> = [];
  return {
    calls,
    specs: () => [readSpec],
    execute: async ({ call, approved }) => {
      calls.push({ name: call.name, approved });
      return handler(call.name, approved);
    },
  };
}

const fast = { retryBaseMs: 0, sleep: async () => {} };

describe("AgentRuntime", () => {
  test("completes a plain text answer and streams events", async () => {
    const provider = new FakeProvider([{ text: "Hello there." }], { chunkSize: 5 });
    const runtime = new AgentRuntime({ provider, ...fast });
    const events: AgentEvent[] = [];
    const result = await runtime.run(
      { task: "Say hello", model: "fake-model", systemPrompt: "" },
      (event) => events.push(event),
    );
    expect(result.ok).toBe(true);
    expect(result.state).toBe("completed");
    expect(result.text).toBe("Hello there.");
    expect(result.steps).toBe(1);
    expect(result.toolCalls).toBe(0);
    expect(runtime.currentState).toBe("idle");
    const states = events.filter((e) => e.type === "state").map((e) => `${e.from}>${e.to}`);
    expect(states).toEqual([
      "idle>planning",
      "planning>waiting_for_model",
      "waiting_for_model>validating",
      "validating>completed",
    ]);
    expect(events.at(-1)?.type).toBe("done");
  });

  test("runs a multi-step tool workflow and returns the final answer", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }] },
      { text: "The file says hi." },
    ]);
    const tools = toolsWith(() => ({ status: "ok", output: "hi" }));
    const seen: string[] = [];
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run(
      { task: "Read a.txt", model: "fake-model", systemPrompt: "" },
      (event) => {
        if (event.type === "tool_result") seen.push(`${event.status}:${event.output}`);
      },
    );
    expect(result.ok).toBe(true);
    expect(result.text).toBe("The file says hi.");
    expect(result.steps).toBe(2);
    expect(result.toolCalls).toBe(1);
    expect(seen).toEqual(["ok:hi"]);
    expect(tools.calls).toEqual([{ name: "read_file", approved: false }]);
    // The tool result came back to the model as a tool message.
    const secondRequest = provider.requests[1];
    const toolMessage = secondRequest?.messages.at(-1);
    expect(toolMessage?.role).toBe("tool");
    expect(toolMessage?.toolCallId).toBe("c1");
    expect(toolMessage?.content).toContain('<tool_result tool="read_file" status="ok">');
    expect(toolMessage?.content).toContain("hi");
  });

  test("asks the permission gate and runs the tool after approval", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }] },
      { text: "Done." },
    ]);
    const tools = toolsWith((_name, approved) =>
      approved
        ? { status: "ok", output: "content" }
        : { status: "needs_permission", reason: "write outside workspace" },
    );
    const gate: PermissionGate = async () => "allow";
    const runtime = new AgentRuntime({ provider, tools, permissionGate: gate, ...fast });
    const states: string[] = [];
    const result = await runtime.run(
      { task: "Edit", model: "fake-model", systemPrompt: "" },
      (event) => {
        if (event.type === "state") states.push(event.to);
      },
    );
    expect(result.ok).toBe(true);
    expect(result.toolCalls).toBe(1);
    expect(tools.calls).toEqual([
      { name: "read_file", approved: false },
      { name: "read_file", approved: true },
    ]);
    expect(states).toContain("waiting_for_permission");
    expect(states).toContain("executing_tool");
  });

  test("denies the tool when the gate denies or is missing", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: {} }] },
      { text: "I could not do it." },
    ]);
    const tools = toolsWith(() => ({ status: "needs_permission", reason: "needs approval" }));
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({ task: "Read", model: "fake-model", systemPrompt: "" });
    expect(result.ok).toBe(true);
    expect(tools.calls).toEqual([{ name: "read_file", approved: false }]);
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage?.content).toContain('status="denied"');
    expect(toolMessage?.content).toContain("needs approval");
  });

  test("reports an unknown tool back to the model without executing it", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "delete_everything", arguments: {} }] },
      { text: "Not available." },
    ]);
    const tools = toolsWith(() => ({ status: "ok", output: "x" }));
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({ task: "Do it", model: "fake-model", systemPrompt: "" });
    expect(result.ok).toBe(true);
    expect(tools.calls).toEqual([]);
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage?.content).toContain('status="error"');
    expect(toolMessage?.content).toContain("Unknown tool: delete_everything");
  });

  test("stops at the step limit", async () => {
    const answers = Array.from({ length: 5 }, (_, i) => ({
      toolCalls: [{ id: `c${i}`, name: "read_file", arguments: {} }],
    }));
    const provider = new FakeProvider(answers);
    const tools = toolsWith(() => ({ status: "ok", output: "x" }));
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({
      task: "Loop",
      model: "fake-model",
      limits: { maxSteps: 2, maxToolCalls: 10 },
      systemPrompt: "",
    });
    expect(result.ok).toBe(false);
    expect(result.state).toBe("failed");
    expect(result.error?.code).toBe("max_steps");
    expect(result.steps).toBe(2);
  });

  test("stops at the tool-call limit", async () => {
    const provider = new FakeProvider([
      {
        toolCalls: [
          { id: "c1", name: "read_file", arguments: {} },
          { id: "c2", name: "read_file", arguments: {} },
        ],
      },
    ]);
    const tools = toolsWith(() => ({ status: "ok", output: "x" }));
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({
      task: "Many",
      model: "fake-model",
      limits: { maxToolCalls: 1 },
      systemPrompt: "",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("max_tool_calls");
    expect(tools.calls).toHaveLength(1);
    expect(tools.calls[0]?.approved).toBe(false);
  });

  test("retries a retryable provider error and then succeeds", async () => {
    const provider = new FakeProvider([
      {
        fail: new ProviderError({
          code: "provider_unavailable",
          message: "Server down.",
          retryable: true,
        }),
      },
      { text: "Recovered." },
    ]);
    const retries: number[] = [];
    const runtime = new AgentRuntime({ provider, ...fast });
    const result = await runtime.run(
      { task: "Hi", model: "fake-model", systemPrompt: "" },
      (event) => {
        if (event.type === "retry") retries.push(event.attempt);
      },
    );
    expect(result.ok).toBe(true);
    expect(result.text).toBe("Recovered.");
    expect(retries).toEqual([1]);
    expect(provider.requests).toHaveLength(2);
  });

  test("fails after exhausting retries", async () => {
    const failure = new ProviderError({
      code: "provider_unavailable",
      message: "Server down.",
      retryable: true,
    });
    const provider = new FakeProvider([{ fail: failure }, { fail: failure }, { fail: failure }]);
    const runtime = new AgentRuntime({ provider, ...fast });
    const result = await runtime.run({
      task: "Hi",
      model: "fake-model",
      limits: { maxRetries: 2 },
      systemPrompt: "",
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("max_retries");
    expect(provider.requests).toHaveLength(3);
  });

  test("does not retry a non-retryable provider error", async () => {
    const provider = new FakeProvider([
      {
        fail: new ProviderError({
          code: "model_not_found",
          message: "Missing model.",
          retryable: false,
        }),
      },
    ]);
    const runtime = new AgentRuntime({ provider, ...fast });
    const result = await runtime.run({ task: "Hi", model: "missing", systemPrompt: "" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("provider_error");
    expect(provider.requests).toHaveLength(1);
  });

  test("fails on an empty answer", async () => {
    const provider = new FakeProvider([{ text: "   " }]);
    const runtime = new AgentRuntime({ provider, ...fast });
    const result = await runtime.run({ task: "Hi", model: "fake-model", systemPrompt: "" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("empty_response");
  });

  test("cancels through the abort signal", async () => {
    const provider = new FakeProvider([{ text: "abc" }]);
    const controller = new AbortController();
    const runtime = new AgentRuntime({ provider, ...fast });
    const pending = runtime.run({
      task: "Hi",
      model: "fake-model",
      signal: controller.signal,
      systemPrompt: "",
    });
    controller.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.state).toBe("cancelled");
    expect(result.error?.code).toBe("cancelled");

    const second = new AgentRuntime({ provider, ...fast });
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await second.run({
      task: "Hi",
      model: "fake-model",
      signal: aborted.signal,
      systemPrompt: "",
    });
    expect(cancelled.ok).toBe(false);
    expect(cancelled.state).toBe("cancelled");
    expect(cancelled.error?.code).toBe("cancelled");
    expect(provider.requests).toHaveLength(1);
  });

  test("cancels while waiting for permission", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: {} }] },
      { text: "never" },
    ]);
    const tools = toolsWith(() => ({ status: "needs_permission", reason: "approve" }));
    const controller = new AbortController();
    const gate: PermissionGate = async () => {
      controller.abort();
      return "allow";
    };
    const runtime = new AgentRuntime({ provider, tools, permissionGate: gate, ...fast });
    const result = await runtime.run({
      task: "Read",
      model: "fake-model",
      signal: controller.signal,
      systemPrompt: "",
    });
    expect(result.state).toBe("cancelled");
    expect(tools.calls).toEqual([{ name: "read_file", approved: false }]);
  });

  test("cuts large tool output before it goes back to the model", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: {} }] },
      { text: "ok" },
    ]);
    const tools = toolsWith(() => ({ status: "ok", output: "x".repeat(500) }));
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({
      task: "Read",
      model: "fake-model",
      limits: { maxToolOutputChars: 100 },
      systemPrompt: "",
    });
    expect(result.ok).toBe(true);
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage?.content).toContain("[output cut: 400 more characters]");
    expect((toolMessage?.content ?? "").length).toBeLessThan(250);
  });

  test("handles a throwing tool as an error result and continues", async () => {
    const provider = new FakeProvider([
      { toolCalls: [{ id: "c1", name: "read_file", arguments: {} }] },
      { text: "Tool failed." },
    ]);
    const tools = toolsWith(() => {
      throw new Error("boom");
    });
    const runtime = new AgentRuntime({ provider, tools, ...fast });
    const result = await runtime.run({ task: "Read", model: "fake-model", systemPrompt: "" });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("Tool failed.");
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage?.content).toContain('status="error"');
    expect(toolMessage?.content).toContain("boom");
  });

  test("rejects a second run while busy", async () => {
    const provider = new FakeProvider([{ text: "one" }, { text: "two" }]);
    const runtime = new AgentRuntime({ provider, ...fast });
    const first = runtime.run({ task: "a", model: "fake-model", systemPrompt: "" });
    await expect(runtime.run({ task: "b", model: "fake-model" })).rejects.toThrow("busy");
    await first;
  });
});

describe("state machine", () => {
  test("allows only declared transitions", () => {
    expect(canTransition("idle", "planning")).toBe(true);
    expect(canTransition("idle", "completed")).toBe(false);
    expect(canTransition("completed", "waiting_for_model")).toBe(false);
    expect(canTransition("planning", "validating")).toBe(false);
  });
});
