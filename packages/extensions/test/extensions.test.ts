import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryAuditLog } from "@kia/permissions";
import { KiaDatabase, SettingsStore } from "@kia/storage";
import { ToolRegistry } from "@kia/tools";
import {
  discoverMcpTools,
  discoverPlugins,
  discoverSkills,
  getEnabledPlugins,
  type HookDefinition,
  loadExtensions,
  type McpServerConfig,
  parsePluginManifest,
  parseSkill,
  runPreToolUseHooks,
  setPluginEnabled,
  skillsPrompt,
} from "../src/index.ts";

const dirs: string[] = [];

function tempDir(prefix = "kia-ext-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(file: string, text: string): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
}

const SKILL_TEXT = [
  "---",
  "name: code-review",
  "description: Review a diff for bugs",
  "---",
  "Read the diff and list real problems only.",
  "",
].join("\n");

describe("skills", () => {
  test("parses a skill with front matter", () => {
    const skill = parseSkill(SKILL_TEXT, "/skills/review.md");
    expect(skill).toEqual({
      name: "code-review",
      description: "Review a diff for bugs",
      body: "Read the diff and list real problems only.",
      path: "/skills/review.md",
    });
  });

  test("rejects missing front matter, bad names, and empty bodies", () => {
    expect(parseSkill("# Just a heading", "a.md")).toBeUndefined();
    expect(parseSkill("---\nname: Bad Name\ndescription: x\n---\nbody", "a.md")).toBeUndefined();
    expect(parseSkill("---\nname: ok\n---\nbody", "a.md")).toBeUndefined();
    expect(parseSkill("---\nname: ok\ndescription: x\n---\n   ", "a.md")).toBeUndefined();
  });

  test("discovers skills, skips missing folders, and reports bad files and duplicates", async () => {
    const root = tempDir();
    write(join(root, "skills", "a.md"), SKILL_TEXT);
    write(join(root, "skills", "b.md"), SKILL_TEXT);
    write(join(root, "skills", "broken.md"), "no front matter");
    write(join(root, "skills", "notes.txt"), "ignored");
    const result = await discoverSkills([join(root, "missing"), join(root, "skills")]);
    expect(result.skills.map((s) => s.name)).toEqual(["code-review"]);
    expect(result.errors).toHaveLength(2);
    expect(result.errors.some((e) => e.includes("broken.md"))).toBe(true);
    expect(result.errors.some((e) => e.includes("Duplicate"))).toBe(true);
  });

  test("builds a prompt that keeps short skills full and cuts long ones", () => {
    expect(skillsPrompt([])).toBe("");
    const short = skillsPrompt([
      { name: "a", description: "does a", body: "BODY-A", path: "a" },
      { name: "b", description: "does b", body: "BODY-B", path: "b" },
    ]);
    expect(short).toContain("BODY-A");
    expect(short).toContain("BODY-B");
    const limited = skillsPrompt(
      [
        { name: "a", description: "does a", body: "x".repeat(200), path: "a" },
        { name: "b", description: "does b", body: "y".repeat(200), path: "b" },
      ],
      120,
    );
    expect(limited).toContain("- a: does a");
    expect(limited).toContain("- b: does b");
    expect(limited).not.toContain("yyyy");
  });
});

describe("plugins", () => {
  const validManifest = {
    name: "my-plugin",
    version: "0.2.0",
    description: "Demo",
    mcp: { demo: { command: "bun", args: ["server.ts"], env: { TOKEN_NAME: "x" } } },
    hooks: [{ event: "pre_tool_use", command: "sh", args: ["-c", "exit 0"], timeoutMs: 1000 }],
  };

  test("accepts a valid manifest and rejects bad ones with clear messages", () => {
    const ok = parsePluginManifest(validManifest, "/plugins/my-plugin");
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.name).toBe("my-plugin");
      expect(ok.value.mcpServers.demo?.args).toEqual(["server.ts"]);
      expect(ok.value.hooks[0]?.event).toBe("pre_tool_use");
    }
    const cases: Array<[unknown, string]> = [
      [null, "JSON object"],
      [{ name: "Bad Name" }, '"name"'],
      [{ name: "ok", mcp: [] }, '"mcp"'],
      [{ name: "ok", mcp: { s: { args: [] } } }, "needs a command"],
      [{ name: "ok", mcp: { "bad name": { command: "x" } } }, "Invalid MCP server name"],
      [{ name: "ok", mcp: { s: { command: "x", env: { A: 1 } } } }, "env must map"],
      [{ name: "ok", hooks: {} }, '"hooks" must be a list'],
      [{ name: "ok", hooks: [{ event: "start", command: "x" }] }, "event must be one of"],
      [{ name: "ok", hooks: [{ event: "pre_tool_use", command: "x", timeoutMs: 5 }] }, "timeoutMs"],
    ];
    for (const [raw, expected] of cases) {
      const parsed = parsePluginManifest(raw, "/dir");
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) expect(parsed.message).toContain(expected);
    }
  });

  test("discovers plugins with their skills, skips folders without plugin.json, and reports errors", async () => {
    const root = tempDir();
    write(join(root, "plugins", "my-plugin", "plugin.json"), JSON.stringify(validManifest));
    write(join(root, "plugins", "my-plugin", "skills", "review.md"), SKILL_TEXT);
    write(join(root, "plugins", "not-a-plugin", "readme.txt"), "x");
    write(join(root, "plugins", "broken", "plugin.json"), "{bad json");
    write(join(root, "plugins", "zz-dup", "plugin.json"), JSON.stringify(validManifest));
    const result = await discoverPlugins([join(root, "plugins")]);
    expect(result.plugins.map((p) => p.name)).toEqual(["my-plugin"]);
    expect(result.plugins[0]?.skills.map((s) => s.name)).toEqual(["code-review"]);
    expect(result.plugins[0]?.mcpServers.demo?.command).toBe("bun");
    expect(result.errors).toHaveLength(2);
    expect(result.errors.some((e) => e.message.includes("not valid JSON"))).toBe(true);
    expect(result.errors.some((e) => e.message.includes("Duplicate plugin name"))).toBe(true);
  });

  test("enabled plugins contribute skills, MCP servers, and hooks; disabled ones do not", async () => {
    const root = tempDir();
    const home = join(root, "home");
    const workspace = join(root, "workspace");
    write(join(home, "plugins", "my-plugin", "plugin.json"), JSON.stringify(validManifest));
    write(join(home, "plugins", "my-plugin", "skills", "review.md"), SKILL_TEXT);
    write(
      join(home, "skills", "user-skill.md"),
      "---\nname: my-style\ndescription: Use short lines\n---\nKeep lines short.",
    );
    write(
      join(workspace, ".kia", "skills", "project-skill.md"),
      "---\nname: project-rules\ndescription: Project rules\n---\nRun bun test.",
    );
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    try {
      const settings = new SettingsStore(database);
      expect(getEnabledPlugins(settings)).toEqual([]);
      const before = await loadExtensions({ home, workspace, settings });
      expect(before.plugins.map((p) => p.name)).toEqual(["my-plugin"]);
      expect(before.skills.map((s) => s.name)).toEqual(["my-style", "project-rules"]);
      expect(before.mcpServers).toEqual({});
      expect(before.hooks).toEqual([]);

      setPluginEnabled(settings, "my-plugin", true);
      setPluginEnabled(settings, "missing", true);
      expect(getEnabledPlugins(settings)).toEqual(["missing", "my-plugin"]);
      setPluginEnabled(settings, "missing", false);
      expect(getEnabledPlugins(settings)).toEqual(["my-plugin"]);

      const after = await loadExtensions({ home, workspace, settings });
      expect(after.enabledNames).toEqual(["my-plugin"]);
      expect(after.skills.map((s) => s.name)).toEqual(["my-style", "project-rules", "code-review"]);
      expect(after.mcpServers.demo?.command).toBe("bun");
      expect(after.hooks).toHaveLength(1);
    } finally {
      database.close();
    }
  });
});

describe("hooks", () => {
  function hook(command: string, args: string[], timeoutMs = 5000): HookDefinition {
    return { event: "pre_tool_use", command, args, timeoutMs, source: "test-plugin" };
  }

  test("allows on exit 0 and denies on exit 2 with the hook message", async () => {
    const workspace = tempDir();
    const allowed = await runPreToolUseHooks([hook("sh", ["-c", "exit 0"])], {
      tool: "read_file",
      args: { path: "a.txt" },
      workspace,
    });
    expect(allowed.allowed).toBe(true);

    const denied = await runPreToolUseHooks(
      [hook("sh", ["-c", "exit 0"]), hook("sh", ["-c", "echo 'no secrets here' >&2; exit 2"])],
      { tool: "write_file", args: { path: ".env" }, workspace },
    );
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe("no secrets here");
    expect(denied.deniedBy).toBe("test-plugin");
  });

  test("passes tool details in environment variables", async () => {
    const workspace = tempDir();
    const result = await runPreToolUseHooks(
      [
        hook("sh", [
          "-c",
          'test "$KIA_HOOK_EVENT" = pre_tool_use && test "$KIA_TOOL_NAME" = run_command && echo "$KIA_TOOL_ARGS" | grep -q "echo hi"',
        ]),
      ],
      { tool: "run_command", args: { command: "echo hi" }, workspace },
    );
    expect(result.allowed).toBe(true);
  });

  test("denies on a failed hook and on a timeout", async () => {
    const workspace = tempDir();
    const failed = await runPreToolUseHooks([hook("sh", ["-c", "exit 1"])], {
      tool: "read_file",
      args: {},
      workspace,
    });
    expect(failed.allowed).toBe(false);
    expect(failed.reason).toContain("exit code 1");

    const slow = await runPreToolUseHooks([hook("sh", ["-c", "sleep 5"], 150)], {
      tool: "read_file",
      args: {},
      workspace,
    });
    expect(slow.allowed).toBe(false);
    expect(slow.reason).toContain("timed out");
  });
});

const FAKE_MCP_SERVER = `
let buf = "";
function send(m) { process.stdout.write(JSON.stringify(m) + "\\n"); }
process.stdin.on("data", (chunk) => {
  buf += new TextDecoder().decode(chunk);
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake-mcp", version: "0.1.0" } } });
    } else if (msg.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
        { name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } },
        { name: "fail", description: "Always fails", inputSchema: { type: "object", properties: {} } }
      ] } });
    } else if (msg.method === "tools/call") {
      if (msg.params.name === "echo") {
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "echo:" + msg.params.arguments.text }] } });
      } else {
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "boom" }], isError: true } });
      }
    }
  }
});
`;

describe("MCP", () => {
  function fakeServer(): { config: McpServerConfig; cwd: string } {
    const dir = tempDir();
    const script = join(dir, "server.mjs");
    writeFileSync(script, FAKE_MCP_SERVER);
    return {
      cwd: dir,
      config: { command: process.execPath, args: [script], env: {}, source: "test" },
    };
  }

  test("discovers tools from a stdio MCP server", async () => {
    const { config, cwd } = fakeServer();
    const result = await discoverMcpTools({ fake: config }, { cwd });
    expect(result.errors).toEqual([]);
    expect(result.tools.map((t) => t.name)).toEqual(["mcp__fake__echo", "mcp__fake__fail"]);
    const echo = result.tools[0];
    expect(echo?.description).toContain("[MCP fake]");
    expect(echo?.parameters.required).toEqual(["text"]);
    expect(echo?.parameters.additionalProperties).toBe(false);
    expect(echo?.action).toBe("execute");
  });

  test("calls a tool through ToolRegistry with permission and audit, and reports tool errors", async () => {
    const { config, cwd } = fakeServer();
    const result = await discoverMcpTools({ fake: config }, { cwd });
    const registry = new ToolRegistry({
      workspace: cwd,
      mode: "ask",
      audit: new InMemoryAuditLog(),
      tools: result.tools,
    });
    const signal = new AbortController().signal;
    const first = await registry.execute({
      call: { id: "1", name: "mcp__fake__echo", arguments: { text: "hi" } },
      approved: false,
      signal,
    });
    expect(first.status).toBe("needs_permission");
    const second = await registry.execute({
      call: { id: "2", name: "mcp__fake__echo", arguments: { text: "hi" } },
      approved: true,
      signal,
    });
    expect(second).toEqual({ status: "ok", output: "echo:hi" });
    const failed = await registry.execute({
      call: { id: "3", name: "mcp__fake__fail", arguments: {} },
      approved: true,
      signal,
    });
    expect(failed).toEqual({ status: "error", message: "boom" });

    const suggest = new ToolRegistry({
      workspace: cwd,
      mode: "suggest",
      audit: new InMemoryAuditLog(),
      tools: result.tools,
    });
    const denied = await suggest.execute({
      call: { id: "4", name: "mcp__fake__echo", arguments: { text: "hi" } },
      approved: true,
      signal,
    });
    expect(denied.status).toBe("denied");
  });

  test("reports a broken server without stopping other servers", async () => {
    const result = await discoverMcpTools(
      {
        broken: { command: "/definitely/not/a/command", args: [], env: {}, source: "test" },
      },
      { cwd: tempDir(), timeoutMs: 500 },
    );
    expect(result.tools).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('MCP server "broken"');
  });
});
