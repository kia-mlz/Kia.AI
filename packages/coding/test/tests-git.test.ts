import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryAuditLog, PermissionEngine } from "@kia/permissions";
import { ToolRegistry } from "@kia/tools";
import {
  detectTestCommands,
  GitWorkspace,
  isValidBranchName,
  requestTestRun,
  runTestCommand,
  runTestsTool,
  suggestCommitMessage,
  summarizeTestOutput,
} from "../src/index.ts";

let ws: string;

beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "kia-coding-proj-"));
});

afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
});

function writePassingTest(): void {
  writeFileSync(
    join(ws, "sample.test.ts"),
    'import { expect, test } from "bun:test";\ntest("adds", () => { expect(1 + 1).toBe(2); });\n',
  );
}

function writeFailingTest(): void {
  writeFileSync(
    join(ws, "sample.test.ts"),
    'import { expect, test } from "bun:test";\ntest("breaks", () => { expect(1).toBe(2); });\n',
  );
}

describe("test detection", () => {
  test("reads package.json scripts in a fixed order", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({
        name: "demo",
        scripts: {
          check: "bun run typecheck && bun test",
          lint: "biome check .",
          test: "bun test",
          build: "bun build",
        },
      }),
    );
    const commands = await detectTestCommands(ws);
    expect(commands.map((c) => c.name)).toEqual(["test", "lint", "build", "check"]);
    expect(commands[0]).toEqual({
      name: "test",
      command: "bun run test",
      reason: 'package.json script "test": bun test',
    });
  });

  test("uses the declared package manager and falls back to bun test", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({
        name: "demo",
        scripts: { test: "vitest run" },
        packageManager: "npm@10.0.0",
      }),
    );
    const withNpm = await detectTestCommands(ws);
    expect(withNpm[0]?.command).toBe("npm run test");

    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "demo" }));
    writeFileSync(join(ws, "bun.lock"), "");
    const fallback = await detectTestCommands(ws);
    expect(fallback[0]).toEqual({
      name: "test",
      command: "bun test",
      reason: "bun project without a test script",
    });
  });

  test("detects python pytest and cargo projects", async () => {
    writeFileSync(join(ws, "Cargo.toml"), '[package]\nname = "demo"\n');
    writeFileSync(join(ws, "pytest.ini"), "[pytest]\n");
    const commands = await detectTestCommands(ws);
    expect(commands.map((c) => c.command).sort()).toEqual(["cargo test", "pytest"]);
  });

  test("returns an empty list for a plain folder", async () => {
    expect(await detectTestCommands(ws)).toEqual([]);
  });
});

describe("test output summary", () => {
  test("parses bun test output", () => {
    const summary = summarizeTestOutput(" 130 pass\n 2 fail\nRan 132 tests across 8 files.\n");
    expect(summary.passed).toBe(130);
    expect(summary.failed).toBe(2);
  });

  test("parses vitest, jest, and pytest lines", () => {
    expect(summarizeTestOutput("Tests  12 passed (12)")).toMatchObject({ passed: 12 });
    expect(summarizeTestOutput("Tests  1 failed | 12 passed (13)")).toMatchObject({
      failed: 1,
      passed: 12,
    });
    expect(summarizeTestOutput("Tests:       1 failed, 2 passed, 3 total")).toMatchObject({
      failed: 1,
      passed: 2,
    });
    expect(summarizeTestOutput("==== 12 passed in 0.42s ====")).toMatchObject({ passed: 12 });
  });

  test("returns no counts for unrelated output", () => {
    const summary = summarizeTestOutput("hello\nworld\n");
    expect(summary.passed).toBeUndefined();
    expect(summary.failed).toBeUndefined();
    expect(summary.lines).toEqual([]);
  });
});

describe("test runs", () => {
  test("runs a passing bun project in auto-edit mode", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test" } }),
    );
    writePassingTest();
    const engine = new PermissionEngine({ workspace: ws, mode: "auto-edit" });
    const outcome = await requestTestRun(ws, { engine, approved: false, timeoutMs: 60_000 });
    expect(outcome.status).toBe("ok");
    if (outcome.status !== "ok") return;
    expect(outcome.results[0]?.ok).toBe(true);
    expect(outcome.results[0]?.summary.passed).toBeGreaterThanOrEqual(1);
  });

  test("reports a failing test as failed", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test" } }),
    );
    writeFailingTest();
    const engine = new PermissionEngine({ workspace: ws, mode: "full-auto" });
    const outcome = await requestTestRun(ws, { engine, approved: false, timeoutMs: 60_000 });
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.results[0]?.ok).toBe(false);
    expect(outcome.results[0]?.summary.failed).toBeGreaterThanOrEqual(1);
  });

  test("asks in ask mode, denies in suggest mode, and reports missing tests", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test" } }),
    );
    writePassingTest();
    const ask = await requestTestRun(ws, {
      engine: new PermissionEngine({ workspace: ws, mode: "ask" }),
      approved: false,
    });
    expect(ask.status).toBe("needs_permission");
    if (ask.status === "needs_permission") expect(ask.command.name).toBe("test");
    const suggest = await requestTestRun(ws, {
      engine: new PermissionEngine({ workspace: ws, mode: "suggest" }),
      approved: true,
    });
    expect(suggest.status).toBe("denied");

    const empty = mkdtempSync(join(tmpdir(), "kia-empty-"));
    try {
      const none = await requestTestRun(empty, {
        engine: new PermissionEngine({ workspace: empty, mode: "full-auto" }),
        approved: false,
      });
      expect(none.status).toBe("no_tests");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("runTestCommand reports a timeout", async () => {
    const result = await runTestCommand(
      ws,
      { name: "slow", command: "sleep 5", reason: "test" },
      { timeoutMs: 300 },
    );
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.durationMs).toBeLessThan(4000);
  });

  test("run_tests tool goes through the registry permission check", async () => {
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({ name: "demo", scripts: { test: "bun test" } }),
    );
    writePassingTest();
    const registry = new ToolRegistry({
      workspace: ws,
      mode: "ask",
      audit: new InMemoryAuditLog(),
      tools: [runTestsTool],
    });
    expect(registry.specs().map((s) => s.name)).toEqual(["run_tests"]);
    const signal = new AbortController().signal;
    const first = await registry.execute({
      call: { id: "1", name: "run_tests", arguments: {} },
      approved: false,
      signal,
    });
    expect(first.status).toBe("needs_permission");
    const second = await registry.execute({
      call: { id: "2", name: "run_tests", arguments: {} },
      approved: true,
      signal,
    });
    expect(second.status).toBe("ok");
    if (second.status === "ok") expect(second.output).toContain("passed");
  });
});

describe("git workflow", () => {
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

  function initRepo(): void {
    git(["init", "-q", "-b", "main"]);
    // Local identity: GitWorkspace runs git without the caller's commit identity
    // variables, so commits must work without a global git config (CI).
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);
    writeFileSync(join(ws, "README.md"), "# Demo\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "initial"]);
  }

  test("branch name validation", () => {
    for (const name of ["feature/diff-preview", "fix-1", "v1.2.3", "a_b"]) {
      expect(isValidBranchName(name)).toBe(true);
    }
    for (const name of [
      "",
      "-bad",
      "a b",
      "a..b",
      "a//b",
      "/lead",
      "trail/",
      "x.lock",
      "@",
      "HEAD",
      "a~b",
      "a^b",
      "a:b",
    ]) {
      expect(isValidBranchName(name)).toBe(false);
    }
  });

  test("suggestCommitMessage picks a scope from the changed files", () => {
    expect(suggestCommitMessage([])).toBe("");
    expect(suggestCommitMessage([{ index: "M", worktree: " ", path: "docs/guide.md" }])).toContain(
      "docs:",
    );
    expect(suggestCommitMessage([{ index: "?", worktree: "?", path: "src/new.ts" }])).toBe(
      "feat: 1 added (src/new.ts)",
    );
    expect(
      suggestCommitMessage([
        { index: "M", worktree: " ", path: "a.ts" },
        { index: "D", worktree: " ", path: "b.ts" },
      ]),
    ).toBe("update: 1 modified, 1 deleted (a.ts, b.ts)");
  });

  test("status, branches, create, switch, and commit on a real repository", async () => {
    initRepo();
    const gw = new GitWorkspace(ws);
    expect((await gw.createBranch("feature/work")).ok).toBe(true);
    expect((await gw.currentBranch()).ok).toBe(true);
    const branch = await gw.currentBranch();
    if (branch.ok) expect(branch.value).toBe("feature/work");
    const duplicate = await gw.createBranch("feature/work");
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error).toContain("already exists");
    const invalid = await gw.createBranch("bad name");
    expect(invalid.ok).toBe(false);

    writeFileSync(join(ws, "new.txt"), "hello\n");
    const status = await gw.status();
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.value.clean).toBe(false);
      expect(status.value.entries[0]?.path).toBe("new.txt");
      expect(suggestCommitMessage(status.value.entries)).toContain("feat:");
    }

    expect((await gw.commit("   ")).ok).toBe(false);
    const committed = await gw.commit("feat: add new file");
    expect(committed.ok).toBe(true);
    if (committed.ok) {
      expect(committed.value.files).toEqual(["new.txt"]);
      expect(committed.value.hash.length).toBeGreaterThan(3);
    }
    const after = await gw.status();
    if (after.ok) expect(after.value.clean).toBe(true);
    const nothing = await gw.commit("empty again");
    expect(nothing.ok).toBe(false);
    if (!nothing.ok) expect(nothing.error).toContain("nothing to commit");

    const switched = await gw.switchBranch("main");
    expect(switched.ok).toBe(true);
    const branches = await gw.branches();
    if (branches.ok) expect(branches.value).toEqual(["feature/work", "main"]);
  });

  test("commit refuses a secret file in the change set", async () => {
    initRepo();
    writeFileSync(join(ws, ".env"), "API_KEY=secret\n");
    const gw = new GitWorkspace(ws);
    const result = await gw.commit("add env");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("secret file");
  });

  test("git commands fail cleanly outside a repository", async () => {
    const gw = new GitWorkspace(ws);
    const status = await gw.status();
    expect(status.ok).toBe(false);
    if (!status.ok) expect(status.error).toContain("not a git repository");
  });
});
