import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeProvider } from "@kia/providers";
import {
  AppEventStore,
  KiaDatabase,
  SessionStore,
  SqliteAuditLog,
  ToolCallStore,
} from "@kia/storage";
import { parseArgs } from "../src/args.ts";
import { ChatRunner } from "../src/runner.ts";

interface Fixture {
  dir: string;
  ws: string;
  database: KiaDatabase;
  cleanup: () => void;
}

function setup(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "kia-cli-"));
  const ws = join(dir, "workspace");
  Bun.spawnSync(["mkdir", "-p", ws]);
  writeFileSync(join(ws, "hello.txt"), "hello from workspace\n");
  const database = KiaDatabase.open({ path: join(dir, "kia.sqlite") });
  database.migrate();
  return {
    dir,
    ws,
    database,
    cleanup: () => {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("parseArgs", () => {
  test("parses commands, flags, and positionals", () => {
    const parsed = parseArgs([
      "ask",
      "read",
      "hello.txt",
      "--model",
      "m1",
      "--mode=auto-edit",
      "--workspace",
      "/ws",
    ]);
    expect(parsed.command).toBe("ask");
    expect(parsed.positionals).toEqual(["read", "hello.txt"]);
    expect(parsed.model).toBe("m1");
    expect(parsed.mode).toBe("auto-edit");
    expect(parsed.workspace).toBe("/ws");
    expect(parsed.error).toBeUndefined();
  });

  test("no arguments means help", () => {
    expect(parseArgs([]).command).toBe("help");
    expect(parseArgs(["--version"]).command).toBe("version");
  });

  test("parses model flags and validates the profile", () => {
    const parsed = parseArgs(["models", "pull", "llama3.2:3b", "--yes", "--profile", "low"]);
    expect(parsed.command).toBe("models");
    expect(parsed.positionals).toEqual(["pull", "llama3.2:3b"]);
    expect(parsed.yes).toBe(true);
    expect(parsed.profile).toBe("low");
    expect(parseArgs(["models", "--profile", "max"]).error).toContain("--profile must be one of");
  });

  test("parses the memory command and validates the category", () => {
    const parsed = parseArgs(["memory", "add", "I", "prefer", "tea", "--category", "user"]);
    expect(parsed.command).toBe("memory");
    expect(parsed.positionals).toEqual(["add", "I", "prefer", "tea"]);
    expect(parsed.category).toBe("user");
    const extract = parseArgs(["memory", "extract", "--session", "s1", "--yes"]);
    expect(extract.session).toBe("s1");
    expect(extract.yes).toBe(true);
    expect(parseArgs(["memory", "list", "--category", "nope"]).error).toContain(
      "--category must be one of",
    );
    const semantic = parseArgs([
      "memory",
      "search",
      "persian",
      "--semantic",
      "--embed-model",
      "nomic-embed-text",
    ]);
    expect(semantic.semantic).toBe(true);
    expect(semantic.embedModel).toBe("nomic-embed-text");
    expect(parseArgs(["memory", "search", "x"]).semantic).toBeUndefined();
    expect(parseArgs(["memory", "index", "--embed-model"]).error).toContain(
      "--embed-model needs a value",
    );
  });

  test("parses the skills and plugins commands", () => {
    expect(parseArgs(["skills"]).command).toBe("skills");
    expect(parseArgs(["skills", "show", "code-review"]).positionals).toEqual([
      "show",
      "code-review",
    ]);
    expect(parseArgs(["plugins", "enable", "my-plugin"]).positionals).toEqual([
      "enable",
      "my-plugin",
    ]);
    expect(parseArgs(["plugins"]).command).toBe("plugins");
  });

  test("parses the media command and --backend", () => {
    const parsed = parseArgs(["media", "image", "a", "red", "cat", "--backend", "fake", "--run"]);
    expect(parsed.command).toBe("media");
    expect(parsed.positionals).toEqual(["image", "a", "red", "cat"]);
    expect(parsed.backend).toBe("fake");
    expect(parsed.run).toBe(true);
    expect(parseArgs(["media", "--backend=none"]).backend).toBe("none");
    expect(parseArgs(["media"]).positionals).toEqual([]);
  });

  test("parses model load options", () => {
    const loaded = parseArgs(["models", "load", "llama3.2:3b", "--keep-alive", "10m"]);
    expect(loaded.positionals).toEqual(["load", "llama3.2:3b"]);
    expect(loaded.keepAlive).toBe("10m");
    expect(parseArgs(["models", "unload", "llama3.2:3b"]).positionals).toEqual([
      "unload",
      "llama3.2:3b",
    ]);
    expect(parseArgs(["models", "load", "x", "--keep-alive"]).error).toContain(
      "--keep-alive needs a value",
    );
  });

  test("reports unknown commands, unknown options, and bad values", () => {
    expect(parseArgs(["nope"]).error).toContain("Unknown command");
    expect(parseArgs(["chat", "--bad", "x"]).error).toContain("Unknown option");
    expect(parseArgs(["chat", "--mode", "yolo"]).error).toContain("--mode must be one of");
    expect(parseArgs(["chat", "--model"]).error).toContain("--model needs a value");
  });
});

describe("ChatRunner", () => {
  test("answers, saves the conversation, and records the run", async () => {
    const fx = setup();
    try {
      const provider = new FakeProvider([{ text: "سلام! چطور کمک کنم؟" }], { chunkSize: 4 });
      const runner = new ChatRunner({
        provider,
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
      });
      const deltas: string[] = [];
      const result = await runner.send("سلام", (event) => {
        if (event.type === "text") deltas.push(event.delta);
      });
      expect(result.ok).toBe(true);
      expect(result.text).toBe("سلام! چطور کمک کنم؟");
      expect(deltas.join("")).toBe(result.text);

      const sessions = new SessionStore(fx.database);
      const session = sessions.get(runner.sessionId);
      expect(session?.title).toBe("سلام");
      expect(sessions.listMessages(runner.sessionId).map((m) => m.role)).toEqual([
        "user",
        "assistant",
      ]);
      const events = new AppEventStore(fx.database).list();
      expect(events[0]?.type).toBe("agent_done");
      const payload = events[0]?.payload as { steps?: number } | undefined;
      expect(payload?.steps).toBe(1);
    } finally {
      fx.cleanup();
    }
  });

  test("handles a tool call with permission and records audit and tool history", async () => {
    const fx = setup();
    try {
      const provider = new FakeProvider([
        {
          toolCalls: [
            { id: "c1", name: "write_file", arguments: { path: "note.txt", content: "saved" } },
          ],
        },
        { text: "Wrote note.txt." },
      ]);
      const asked: string[] = [];
      const runner = new ChatRunner({
        provider,
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
        permissionGate: async (call) => {
          asked.push(call.name);
          return "allow";
        },
      });
      const result = await runner.send("Write note.txt");
      expect(result.ok).toBe(true);
      expect(asked).toEqual(["write_file"]);
      expect(readFileSync(join(fx.ws, "note.txt"), "utf8")).toBe("saved");

      const messages = new SessionStore(fx.database).listMessages(runner.sessionId);
      expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
      expect(messages[1]?.toolCalls?.[0]?.name).toBe("write_file");
      expect(messages[2]?.content).toContain("Wrote 5 characters");

      const audit = new SqliteAuditLog(fx.database).list();
      expect(audit.map((e) => `${e.tool}:${e.outcome}`)).toEqual([
        "write_file:ok",
        "write_file:needs_permission",
      ]);
      const calls = new ToolCallStore(fx.database).list({ sessionId: runner.sessionId });
      expect(calls).toHaveLength(2);
      expect(calls[0]?.outcome).toBe("ok");
    } finally {
      fx.cleanup();
    }
  });

  test("a denied tool call is reported to the model and saved", async () => {
    const fx = setup();
    try {
      const provider = new FakeProvider([
        { toolCalls: [{ id: "c1", name: "run_command", arguments: { command: "echo hi" } }] },
        { text: "Understood, I will not run it." },
      ]);
      const runner = new ChatRunner({
        provider,
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
        permissionGate: async () => "deny",
      });
      const result = await runner.send("Run echo");
      expect(result.ok).toBe(true);
      const messages = new SessionStore(fx.database).listMessages(runner.sessionId);
      const toolMessage = messages.find((m) => m.role === "tool");
      expect(toolMessage?.content).toContain("Permission denied");
    } finally {
      fx.cleanup();
    }
  });

  test("continues a saved session and sends the earlier messages as history", async () => {
    const fx = setup();
    try {
      const first = new ChatRunner({
        provider: new FakeProvider([{ text: "First answer." }]),
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
      });
      const firstResult = await first.send("First question");
      expect(firstResult.ok).toBe(true);

      const provider = new FakeProvider([{ text: "Second answer." }]);
      const second = new ChatRunner({
        provider,
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        sessionId: first.sessionId,
        retryBaseMs: 0,
      });
      expect(second.sessionId).toBe(first.sessionId);
      const secondResult = await second.send("Second question");
      expect(secondResult.ok).toBe(true);
      const sent = provider.requests[0]?.messages ?? [];
      const contents = sent.map((m) => `${m.role}:${m.content.slice(0, 40)}`);
      expect(contents.some((c) => c.startsWith("user:First question"))).toBe(true);
      expect(contents.some((c) => c.startsWith("assistant:First answer."))).toBe(true);
      expect(contents.at(-1)).toBe("user:Second question");
      expect(new SessionStore(fx.database).countMessages(first.sessionId)).toBe(4);
    } finally {
      fx.cleanup();
    }
  });

  test("switch mode and model at runtime", async () => {
    const fx = setup();
    try {
      const runner = new ChatRunner({
        provider: new FakeProvider([
          {
            toolCalls: [
              { id: "c1", name: "write_file", arguments: { path: "a.txt", content: "x" } },
            ],
          },
          { text: "done" },
        ]),
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
      });
      runner.setMode("auto-edit");
      runner.setModel("other-model");
      expect(runner.currentMode).toBe("auto-edit");
      expect(runner.currentModel).toBe("other-model");
      // Auto-Edit allows the write inside the workspace without a gate.
      const result = await runner.send("Write a.txt");
      expect(result.ok).toBe(true);
      expect(readFileSync(join(fx.ws, "a.txt"), "utf8")).toBe("x");
      expect(new SessionStore(fx.database).get(runner.sessionId)?.model).toBe("other-model");
    } finally {
      fx.cleanup();
    }
  });

  test("rejects an empty message and an unknown session", async () => {
    const fx = setup();
    try {
      const runner = new ChatRunner({
        provider: new FakeProvider([]),
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
      });
      expect(() => {
        new ChatRunner({
          provider: new FakeProvider([]),
          database: fx.database,
          workspace: fx.ws,
          mode: "ask",
          model: "fake-model",
          sessionId: "missing",
        });
      }).toThrow("Session not found");
      const result = await runner.send("   ");
      expect(result.ok).toBe(false);
      expect(result.error).toContain("empty");
    } finally {
      fx.cleanup();
    }
  });

  test("reports a model failure without saving an assistant message", async () => {
    const fx = setup();
    try {
      const runner = new ChatRunner({
        provider: new FakeProvider([]),
        database: fx.database,
        workspace: fx.ws,
        mode: "ask",
        model: "fake-model",
        retryBaseMs: 0,
      });
      const result = await runner.send("Hello");
      expect(result.ok).toBe(false);
      expect(result.error).toContain("no scripted answer");
      const messages = new SessionStore(fx.database).listMessages(runner.sessionId);
      expect(messages.map((m) => m.role)).toEqual(["user"]);
      expect(new AppEventStore(fx.database).list()[0]?.type).toBe("agent_failed");
    } finally {
      fx.cleanup();
    }
  });
});
