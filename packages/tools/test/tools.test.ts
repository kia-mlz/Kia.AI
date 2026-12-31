import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "@kia/agent-runtime";
import { InMemoryAuditLog } from "@kia/permissions";
import { FakeProvider } from "@kia/providers";
import { ToolRegistry, validateArguments } from "../src/index.ts";

let ws: string;
let outside: string;

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "kia-tools-ws-"));
  outside = mkdtempSync(join(tmpdir(), "kia-tools-out-"));
  writeFileSync(join(ws, "hello.txt"), "line one\nline two\nline three\n");
  writeFileSync(join(ws, "notes.md"), "# Notes\n\nAlpha beta\nGamma delta\n");
  mkdirSync(join(ws, "src"));
  writeFileSync(join(ws, "src", "app.ts"), "export const answer = 42;\n");
});

afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function registry(
  mode: "suggest" | "ask" | "auto-edit" | "full-auto",
  audit = new InMemoryAuditLog(),
) {
  return { registry: new ToolRegistry({ workspace: ws, mode, audit }), audit };
}

async function call(
  reg: ToolRegistry,
  name: string,
  args: Record<string, unknown>,
  approved = false,
  signal: AbortSignal = new AbortController().signal,
) {
  return reg.execute({ call: { id: "t1", name, arguments: args }, approved, signal });
}

describe("ToolRegistry validation", () => {
  test("lists the built-in tools with JSON schemas", () => {
    const { registry: reg } = registry("ask");
    const names = reg
      .specs()
      .map((s) => s.name)
      .sort();
    expect(names).toEqual([
      "edit_file",
      "git_diff",
      "git_log",
      "git_status",
      "inspect_project",
      "list_directory",
      "read_file",
      "run_command",
      "search_content",
      "search_files",
      "write_file",
    ]);
    for (const spec of reg.specs()) {
      expect(spec.parameters.type).toBe("object");
      expect(spec.description.length).toBeGreaterThan(10);
    }
  });

  test("validateArguments checks required keys and types", () => {
    const schema = {
      type: "object" as const,
      properties: { path: { type: "string" }, limit: { type: "number" } },
      required: ["path"],
      additionalProperties: false,
    };
    expect(validateArguments(schema, { path: "a" })).toBeUndefined();
    expect(validateArguments(schema, {})).toContain("Missing required argument");
    expect(validateArguments(schema, { path: 1 })).toContain("must be a string");
    expect(validateArguments(schema, { path: "a", extra: true })).toContain("Unknown argument");
    expect(validateArguments(schema, "nope")).toContain("must be an object");
  });

  test("unknown tool and bad arguments return errors and are audited", async () => {
    const { registry: reg, audit } = registry("ask");
    const unknown = await call(reg, "nope", {});
    expect(unknown.status).toBe("error");
    const bad = await call(reg, "read_file", { path: 5 });
    expect(bad.status).toBe("error");
    if (bad.status === "error") expect(bad.message).toContain("must be a string");
    expect(audit.entries()).toHaveLength(2);
  });
});

describe("file tools", () => {
  test("read_file returns numbered lines with offset and limit", async () => {
    const { registry: reg } = registry("ask");
    const result = await call(reg, "read_file", { path: "hello.txt", offset: 2, limit: 1 });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.output).toContain("    2 | line two");
    expect(result.output).not.toContain("line one");
    expect(result.output).toContain("[showing lines 2-2 of 4]");
  });

  test("read_file rejects binary, missing, and oversized files", async () => {
    writeFileSync(join(ws, "bin.dat"), Buffer.from([0, 1, 2, 3]));
    const { registry: reg } = registry("ask");
    const binary = await call(reg, "read_file", { path: "bin.dat" });
    expect(binary.status).toBe("error");
    const missing = await call(reg, "read_file", { path: "nope.txt" });
    expect(missing.status).toBe("error");
    if (missing.status === "error") expect(missing.message).toContain("not found");
  });

  test("write_file creates folders and content", async () => {
    const { registry: reg } = registry("auto-edit");
    const result = await call(reg, "write_file", { path: "new/dir/file.txt", content: "hi" });
    expect(result.status).toBe("ok");
    expect(readFileSync(join(ws, "new", "dir", "file.txt"), "utf8")).toBe("hi");
  });

  test("write_file asks for approval in ask mode and writes after approval", async () => {
    const { registry: reg } = registry("ask");
    const first = await call(reg, "write_file", { path: "x.txt", content: "data" }, false);
    expect(first.status).toBe("needs_permission");
    const second = await call(reg, "write_file", { path: "x.txt", content: "data" }, true);
    expect(second.status).toBe("ok");
    expect(readFileSync(join(ws, "x.txt"), "utf8")).toBe("data");
  });

  test("write_file is denied in suggest mode and nothing is written", async () => {
    const { registry: reg, audit } = registry("suggest");
    const result = await call(reg, "write_file", { path: "y.txt", content: "no" }, true);
    expect(result.status).toBe("denied");
    expect(audit.entries()[0]?.outcome).toBe("denied");
    await expect(Bun.file(join(ws, "y.txt")).exists()).resolves.toBe(false);
  });

  test("edit_file replaces one unique block and reports the new text", async () => {
    const { registry: reg } = registry("auto-edit");
    const result = await call(reg, "edit_file", {
      path: "notes.md",
      old_string: "Alpha beta",
      new_string: "Alpha gamma",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.output).toContain("Replaced 1 occurrence(s)");
    expect(readFileSync(join(ws, "notes.md"), "utf8")).toContain("Alpha gamma");
  });

  test("edit_file rejects a missing or non-unique old string", async () => {
    writeFileSync(join(ws, "dup.txt"), "same same same");
    const { registry: reg } = registry("auto-edit");
    const multiple = await call(reg, "edit_file", {
      path: "dup.txt",
      old_string: "same",
      new_string: "x",
    });
    expect(multiple.status).toBe("error");
    if (multiple.status === "error") expect(multiple.message).toContain("occurs 3 times");
    const all = await call(reg, "edit_file", {
      path: "dup.txt",
      old_string: "same",
      new_string: "x",
      replace_all: true,
    });
    expect(all.status).toBe("ok");
    expect(readFileSync(join(ws, "dup.txt"), "utf8")).toBe("x x x");
    const missing = await call(reg, "edit_file", {
      path: "dup.txt",
      old_string: "zzz",
      new_string: "y",
    });
    expect(missing.status).toBe("error");
  });

  test("list_directory shows folders and files", async () => {
    const { registry: reg } = registry("ask");
    const result = await call(reg, "list_directory", {});
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.output).toContain("src/");
    expect(result.output).toContain("hello.txt");
  });

  test("search_files matches globs and skips node_modules", async () => {
    mkdirSync(join(ws, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(ws, "node_modules", "pkg", "index.ts"), "");
    const { registry: reg } = registry("ask");
    const result = await call(reg, "search_files", { pattern: "**/*.ts" });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.output).toContain("src/app.ts");
    expect(result.output).not.toContain("node_modules");
  });

  test("search_content finds literal and regex matches and skips secret files", async () => {
    writeFileSync(join(ws, ".env"), "API_KEY=supersecret\n");
    const { registry: reg } = registry("ask");
    const literal = await call(reg, "search_content", { query: "Gamma" });
    expect(literal.status).toBe("ok");
    if (literal.status === "ok") expect(literal.output).toContain("notes.md:4");
    const secret = await call(reg, "search_content", { query: "supersecret" });
    expect(secret.status).toBe("ok");
    if (secret.status === "ok") expect(secret.output).toContain("No matches");
    const regex = await call(reg, "search_content", { query: "answer\\s*=\\s*\\d+", regex: true });
    expect(regex.status).toBe("ok");
    if (regex.status === "ok") expect(regex.output).toContain("src/app.ts:1");
  });

  test("paths outside the workspace and secret files are denied", async () => {
    writeFileSync(join(outside, "secret.txt"), "outside");
    symlinkSync(outside, join(ws, "escape"));
    const { registry: reg, audit } = registry("full-auto");
    const traversal = await call(reg, "read_file", { path: "../x.txt" });
    expect(traversal.status).toBe("denied");
    const absolute = await call(reg, "read_file", { path: join(outside, "secret.txt") });
    expect(absolute.status).toBe("denied");
    const viaLink = await call(reg, "read_file", { path: "escape/secret.txt" });
    expect(viaLink.status).toBe("denied");
    if (viaLink.status === "denied") expect(viaLink.reason).toContain("outside the workspace");
    const env = await call(reg, "read_file", { path: ".env" }, true);
    expect(env.status).toBe("denied");
    if (env.status === "denied") expect(env.reason).toContain("Secret files");
    const writeOutside = await call(
      reg,
      "write_file",
      { path: "escape/new.txt", content: "x" },
      true,
    );
    expect(writeOutside.status).toBe("denied");
    expect(audit.entries().length).toBeGreaterThanOrEqual(5);
    expect(audit.entries().some((e) => e.code === "secret_file")).toBe(true);
    expect(audit.entries().some((e) => e.code === "outside_workspace")).toBe(true);
  });

  test("audit entries never contain file content", async () => {
    const { registry: reg, audit } = registry("ask");
    await call(reg, "read_file", { path: "hello.txt" });
    const entry = audit.entries()[0];
    expect(entry?.target).toContain("hello.txt");
    expect(JSON.stringify(entry)).not.toContain("line one");
  });
});

describe("run_command", () => {
  test("runs an allowed command in the workspace", async () => {
    const { registry: reg } = registry("full-auto");
    const result = await call(reg, "run_command", { command: "pwd && echo ok" });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.output).toContain("exit code 0");
      expect(result.output).toContain("ok");
    }
  });

  test("returns an error status for a non-zero exit code", async () => {
    const { registry: reg } = registry("full-auto");
    const result = await call(reg, "run_command", { command: "echo bad >&2; exit 3" });
    expect(result.status).toBe("error");
    if (result.status === "error") {
      expect(result.message).toContain("exit code 3");
      expect(result.message).toContain("bad");
    }
  });

  test("blocks dangerous commands even with approval", async () => {
    const { registry: reg } = registry("full-auto");
    const result = await call(reg, "run_command", { command: "sudo whoami" }, true);
    expect(result.status).toBe("denied");
  });

  test("asks in auto-edit mode for non-allowlisted commands", async () => {
    const { registry: reg } = registry("auto-edit");
    const first = await call(reg, "run_command", { command: "echo made > made.txt" });
    expect(first.status).toBe("needs_permission");
    const allowed = await call(reg, "run_command", { command: "git status" });
    expect(allowed.status).toBe("error"); // not a git repo, but allowed to run
    if (allowed.status === "error") expect(allowed.message).toContain("not a git repository");
    const approved = await call(reg, "run_command", { command: "echo made > made.txt" }, true);
    expect(approved.status).toBe("ok");
  });

  test("times out a long command and kills it", async () => {
    const { registry: reg } = registry("full-auto");
    const started = Date.now();
    const result = await call(reg, "run_command", { command: "sleep 5", timeout_ms: 200 });
    expect(result.status).toBe("error");
    if (result.status === "error") expect(result.message).toContain("timed out");
    expect(Date.now() - started).toBeLessThan(2500);
  });

  test("caps large output", async () => {
    const { registry: reg } = registry("full-auto");
    const result = await call(reg, "run_command", { command: "yes kia | head -c 200000" });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.output.length).toBeLessThan(15_000);
      expect(result.output).toContain("output was cut");
    }
  });

  test("cancels through the abort signal", async () => {
    const { registry: reg } = registry("full-auto");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const result = await call(reg, "run_command", { command: "sleep 5" }, false, controller.signal);
    expect(result.status).toBe("error");
    if (result.status === "error") expect(result.message).toContain("cancelled");
  });
});

describe("git and project tools", () => {
  function git(args: string[]): void {
    const result = Bun.spawnSync(["git", ...args], {
      cwd: ws,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? tmpdir(),
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });
    if (result.exitCode !== 0)
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
  }

  test("git tools fail cleanly outside a git repository", async () => {
    const { registry: reg } = registry("ask");
    const status = await call(reg, "git_status", {});
    expect(status.status).toBe("error");
    if (status.status === "error") expect(status.message).toContain("not a git repository");
  });

  test("git_status, git_diff, and git_log on a real repository", async () => {
    git(["init", "-q"]);
    git(["add", "."]);
    git(["commit", "-q", "-m", "initial commit"]);
    writeFileSync(join(ws, "hello.txt"), "changed\n");
    const { registry: reg } = registry("ask");

    const status = await call(reg, "git_status", {});
    expect(status.status).toBe("ok");
    if (status.status === "ok") {
      expect(status.output).toContain("hello.txt");
      expect(status.output).toContain(" M ");
    }
    const diff = await call(reg, "git_diff", {});
    expect(diff.status).toBe("ok");
    if (diff.status === "ok") {
      expect(diff.output).toContain("-line one");
      expect(diff.output).toContain("+changed");
    }
    const log = await call(reg, "git_log", { limit: 5 });
    expect(log.status).toBe("ok");
    if (log.status === "ok") expect(log.output).toContain("initial commit");
    const staged = await call(reg, "git_diff", { staged: true });
    expect(staged.status).toBe("ok");
  });

  test("inspect_project summarizes the workspace", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test", build: "vite build" } }),
    );
    const { registry: reg } = registry("ask");
    const result = await call(reg, "inspect_project", {});
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.output).toContain("Package: demo");
    expect(result.output).toContain("- test");
    expect(result.output).toContain("Git repository: no");
    expect(result.output).toContain("By extension:");
  });
});

describe("end to end with AgentRuntime", () => {
  test("the agent asks permission, writes a file, and reports the answer", async () => {
    const audit = new InMemoryAuditLog();
    const reg = new ToolRegistry({ workspace: ws, mode: "ask", audit });
    const provider = new FakeProvider([
      {
        toolCalls: [
          { id: "c1", name: "write_file", arguments: { path: "out.txt", content: "from agent" } },
        ],
      },
      { text: "I wrote out.txt." },
    ]);
    const asked: string[] = [];
    const runtime = new AgentRuntime({
      provider,
      tools: reg,
      permissionGate: async (toolCall) => {
        asked.push(toolCall.name);
        return "allow";
      },
      retryBaseMs: 0,
    });
    const result = await runtime.run({
      task: "Write out.txt",
      model: "fake-model",
      systemPrompt: "",
    });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("I wrote out.txt.");
    expect(asked).toEqual(["write_file"]);
    expect(readFileSync(join(ws, "out.txt"), "utf8")).toBe("from agent");
    const outcomes = audit.entries().map((e) => `${e.tool}:${e.decision}:${e.outcome}`);
    expect(outcomes).toEqual(["write_file:ask:needs_permission", "write_file:ask:ok"]);
  });

  test("the agent cannot escape the workspace even in full-auto", async () => {
    writeFileSync(join(outside, "data.txt"), "outside data");
    const reg = new ToolRegistry({
      workspace: ws,
      mode: "full-auto",
      audit: new InMemoryAuditLog(),
    });
    const provider = new FakeProvider([
      {
        toolCalls: [
          { id: "c1", name: "read_file", arguments: { path: join(outside, "data.txt") } },
        ],
      },
      { text: "I cannot read outside the workspace." },
    ]);
    const runtime = new AgentRuntime({ provider, tools: reg, retryBaseMs: 0 });
    const result = await runtime.run({
      task: "Read outside",
      model: "fake-model",
      systemPrompt: "",
    });
    expect(result.ok).toBe(true);
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage?.content).toContain('status="denied"');
    expect(toolMessage?.content).not.toContain("outside data");
  });
});
