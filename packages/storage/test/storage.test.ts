import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  backupDatabase,
  backupFilePath,
  CheckpointStore,
  KiaDatabase,
  LATEST_SCHEMA_VERSION,
  MemoryEmbeddingStore,
  MemoryStore,
  MigrationError,
  ProjectStore,
  RestoreError,
  restoreDatabase,
  SessionStore,
  SettingsStore,
  SqliteAuditLog,
  ToolCallStore,
} from "../src/index.ts";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "kia-storage-"));
}

function openMigrated(dir: string): KiaDatabase {
  const database = KiaDatabase.open({ path: join(dir, "kia.sqlite") });
  database.migrate();
  return database;
}

describe("database and migrations", () => {
  test("a fresh database migrates to the latest version", () => {
    const dir = tempDir();
    try {
      const database = KiaDatabase.open({ path: join(dir, "nested", "kia.sqlite") });
      expect(database.schemaVersion).toBe(0);
      const result = database.migrate();
      expect(result.applied).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(result.version).toBe(LATEST_SCHEMA_VERSION);
      expect(database.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(database.integrityCheck()).toBe("ok");
      database.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("migrate is idempotent and persists across reopen", () => {
    const dir = tempDir();
    try {
      const path = join(dir, "kia.sqlite");
      const first = KiaDatabase.open({ path });
      first.migrate();
      first.close();
      const second = KiaDatabase.open({ path });
      const again = second.migrate();
      expect(again.applied).toEqual([]);
      expect(again.version).toBe(LATEST_SCHEMA_VERSION);
      second.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a failed migration rolls back completely", () => {
    const dir = tempDir();
    try {
      const database = KiaDatabase.open({
        path: join(dir, "kia.sqlite"),
        migrations: [
          {
            version: 1,
            name: "first",
            sql: "CREATE TABLE kept (id TEXT PRIMARY KEY);",
          },
          {
            version: 2,
            name: "broken",
            sql: "CREATE TABLE half (id TEXT PRIMARY KEY); INSERT INTO missing_table VALUES (1);",
          },
        ],
      });
      expect(() => database.migrate()).toThrow(MigrationError);
      // Version 1 stays applied. Only the failing migration rolls back.
      expect(database.schemaVersion).toBe(1);
      const tables = database.db
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
        )
        .all()
        .map((row) => row.name);
      expect(tables).toContain("kept");
      expect(tables).not.toContain("half");
      // Fix the bad migration: a corrected version 2 applies cleanly.
      database.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a database newer than the code is refused", () => {
    const dir = tempDir();
    try {
      const database = KiaDatabase.open({
        path: join(dir, "kia.sqlite"),
        migrations: [{ version: 99, name: "future", sql: "CREATE TABLE future (id TEXT);" }],
      });
      database.migrate();
      database.close();
      const older = KiaDatabase.open({ path: join(dir, "kia.sqlite") });
      expect(() => older.migrate()).toThrow(MigrationError);
      older.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("two connections share one file with WAL", () => {
    const dir = tempDir();
    try {
      const path = join(dir, "kia.sqlite");
      const a = KiaDatabase.open({ path });
      a.migrate();
      const b = KiaDatabase.open({ path });
      new SettingsStore(a).set("theme", "dark");
      expect(new SettingsStore(b).get("theme")).toBe("dark");
      new SettingsStore(b).set("lang", "fa");
      expect(new SettingsStore(a).get("lang")).toBe("fa");
      a.close();
      b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("settings", () => {
  test("get, set, overwrite, JSON, delete, all", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const settings = new SettingsStore(database);
    expect(settings.get("missing")).toBeUndefined();
    settings.set("model", "qwen2.5-coder:7b");
    expect(settings.get("model")).toBe("qwen2.5-coder:7b");
    settings.set("model", "llama3.2:3b");
    expect(settings.get("model")).toBe("llama3.2:3b");
    settings.setJson("window", { width: 1200, height: 800 });
    expect(settings.getJson("window", { width: 0, height: 0 })).toEqual({
      width: 1200,
      height: 800,
    });
    settings.set("broken", "{not json");
    expect(settings.getJson("broken", { safe: true })).toEqual({ safe: true });
    expect(Object.keys(settings.all()).sort()).toEqual(["broken", "model", "window"]);
    expect(settings.delete("model")).toBe(true);
    expect(settings.delete("model")).toBe(false);
    database.close();
  });
});

describe("projects", () => {
  test("create, duplicate path, update, list, delete", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const projects = new ProjectStore(database);
    const created = projects.create({ name: "Demo", path: "/tmp/demo", description: "Test" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(projects.create({ name: "Again", path: "/tmp/demo" })).toEqual({
      ok: false,
      error: "duplicate_path",
    });
    expect(projects.create({ name: "  ", path: "/tmp/x" }).ok).toBe(false);
    expect(projects.findByPath("/tmp/demo")?.id).toBe(created.value.id);
    const updated = projects.update(created.value.id, { name: "Renamed" });
    expect(updated.ok).toBe(true);
    if (updated.ok) expect(updated.value.name).toBe("Renamed");
    expect(projects.update("missing", { name: "x" })).toEqual({ ok: false, error: "not_found" });
    expect(projects.list()).toHaveLength(1);
    expect(projects.delete(created.value.id)).toBe(true);
    expect(projects.get(created.value.id)).toBeUndefined();
    database.close();
  });
});

describe("sessions and messages", () => {
  test("stores an ordered conversation and rebuilds provider history", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const sessions = new SessionStore(database);
    const session = sessions.create({ title: "First chat", model: "fake-model" });
    sessions.addMessage(session.id, { role: "user", content: "سلام" });
    sessions.addMessage(session.id, {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "a.txt" } }],
    });
    sessions.addMessage(session.id, {
      role: "tool",
      content: "<tool_result>hi</tool_result>",
      toolCallId: "c1",
      name: "read_file",
    });
    sessions.addMessage(session.id, { role: "assistant", content: "Done." });

    const stored = sessions.listMessages(session.id);
    expect(stored.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(sessions.countMessages(session.id)).toBe(4);
    const history = sessions.history(session.id);
    expect(history[0]).toEqual({ role: "user", content: "سلام" });
    expect(history[1]?.toolCalls?.[0]?.name).toBe("read_file");
    expect(history[2]).toEqual({
      role: "tool",
      content: "<tool_result>hi</tool_result>",
      toolCallId: "c1",
      name: "read_file",
    });
    expect(sessions.history(session.id, { limit: 2 }).map((m) => m.content)).toEqual([
      "<tool_result>hi</tool_result>",
      "Done.",
    ]);
    database.close();
  });

  test("sessions list, filter by project, archive, rename, setModel, delete cascade", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const projects = new ProjectStore(database);
    const sessions = new SessionStore(database);
    const project = projects.create({ name: "P", path: "/tmp/p" });
    if (!project.ok) throw new Error("project");
    const a = sessions.create({ title: "A", projectId: project.value.id });
    const b = sessions.create({ title: "B" });
    sessions.create({ title: "C" });
    expect(sessions.list({ projectId: project.value.id })).toHaveLength(1);
    expect(sessions.list()).toHaveLength(3);
    expect(sessions.rename(a.id, "A2")).toBe(true);
    expect(sessions.get(a.id)?.title).toBe("A2");
    expect(sessions.setModel(a.id, "m")).toBe(true);
    expect(sessions.get(a.id)?.model).toBe("m");
    expect(sessions.setArchived(b.id, true)).toBe(true);
    expect(
      sessions
        .list()
        .map((s) => s.title)
        .sort(),
    ).toEqual(["A2", "C"]);
    expect(sessions.list({ includeArchived: true })).toHaveLength(3);

    sessions.addMessage(b.id, { role: "user", content: "x" });
    new CheckpointStore(database).save(b.id, { step: 1 });
    // Deleting a project keeps sessions and their messages.
    expect(projects.delete(project.value.id)).toBe(true);
    expect(sessions.get(a.id)?.projectId).toBeNull();
    // Deleting a session removes its messages and checkpoints.
    expect(sessions.delete(b.id)).toBe(true);
    const leftover = database.db
      .query<{ count: number }, []>(
        "SELECT (SELECT COUNT(*) FROM messages WHERE session_id NOT IN (SELECT id FROM sessions)) + (SELECT COUNT(*) FROM checkpoints WHERE session_id NOT IN (SELECT id FROM sessions)) AS count",
      )
      .get();
    expect(leftover?.count).toBe(0);
    database.close();
  });

  test("trimMessages drops the oldest messages and keeps order", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const sessions = new SessionStore(database);
    const session = sessions.create();
    for (let i = 1; i <= 10; i++)
      sessions.addMessage(session.id, { role: "user", content: `m${i}` });
    expect(sessions.trimMessages(session.id, 4)).toBe(6);
    expect(sessions.listMessages(session.id).map((m) => m.content)).toEqual([
      "m7",
      "m8",
      "m9",
      "m10",
    ]);
    const next = sessions.addMessage(session.id, { role: "user", content: "m11" });
    expect(next.seq).toBe(11);
    expect(sessions.trimMessages(session.id, 100)).toBe(0);
    database.close();
  });

  test("handles a long conversation (500 messages) and paging", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const sessions = new SessionStore(database);
    const session = sessions.create();
    for (let i = 0; i < 500; i++) {
      sessions.addMessage(session.id, {
        role: i % 2 === 0 ? "user" : "assistant",
        content: `m${i}`,
      });
    }
    expect(sessions.countMessages(session.id)).toBe(500);
    const page = sessions.listMessages(session.id, { limit: 10 });
    expect(page.map((m) => m.content)).toEqual(Array.from({ length: 10 }, (_, i) => `m${490 + i}`));
    expect(page.map((m) => m.seq)).toEqual([491, 492, 493, 494, 495, 496, 497, 498, 499, 500]);
    database.close();
  });
});

describe("memory", () => {
  test("create detects duplicates and tracks sources and versions", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const memory = new MemoryStore(database);
    const created = memory.create({
      category: "user",
      content: "Prefers Persian answers",
      source: "chat:1",
      confidence: 0.9,
    });
    expect(created.duplicate).toBe(false);
    expect(created.memory.version).toBe(1);
    const again = memory.create({
      category: "user",
      content: "  prefers   persian answers ",
      source: "chat:2",
    });
    expect(again.duplicate).toBe(true);
    expect(again.memory.id).toBe(created.memory.id);

    const updated = memory.update(created.memory.id, {
      content: "Prefers Persian answers by default",
      source: "user-edit",
    });
    expect(updated?.version).toBe(2);
    expect(updated?.content).toBe("Prefers Persian answers by default");
    expect(memory.sources(created.memory.id)).toEqual(["chat:1", "user-edit"]);
    expect(memory.update("missing", { content: "x" })).toBeUndefined();
    expect(() => memory.create({ category: "user", content: "   " })).toThrow("empty");
    database.close();
  });

  test("embeddings store vectors, follow memory updates and deletion", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const memory = new MemoryStore(database);
    const embeddings = new MemoryEmbeddingStore(database);
    const project = new ProjectStore(database).create({ name: "P", path: "/tmp/p" });
    if (!project.ok) throw new Error("project");
    const created = memory.create({
      category: "user",
      content: "Prefers Persian answers",
      projectId: project.value.id,
    });
    const id = created.memory.id;
    expect(embeddings.get(id)).toBeUndefined();
    embeddings.set(id, "nomic-embed-text", [0.5, -0.25, 1]);
    const stored = embeddings.get(id);
    expect(stored?.model).toBe("nomic-embed-text");
    expect(stored?.dimensions).toBe(3);
    expect(stored?.vector.length).toBe(3);
    expect(stored?.vector[0]).toBeCloseTo(0.5, 5);
    expect(stored?.vector[1]).toBeCloseTo(-0.25, 5);
    expect(embeddings.count()).toBe(1);
    // A new model or vector replaces the old one (still one row).
    embeddings.set(id, "other-model", [1, 0]);
    expect(embeddings.get(id)?.model).toBe("other-model");
    expect(embeddings.get(id)?.dimensions).toBe(2);
    expect(embeddings.count()).toBe(1);
    expect(() => embeddings.set(id, "m", [])).toThrow("empty");
    expect(() => embeddings.set(id, " ", [1])).toThrow("model");
    expect(() => embeddings.set(id, "m", [Number.NaN])).toThrow("finite");

    // Changing the memory text drops the stale vector.
    memory.update(id, { content: "Prefers English answers" });
    expect(embeddings.get(id)).toBeUndefined();

    embeddings.set(id, "m", [0.1, 0.2]);
    // Deleting the memory removes its vector (foreign key cascade).
    expect(memory.delete(id)).toBe(true);
    expect(embeddings.get(id)).toBeUndefined();
    expect(embeddings.count()).toBe(0);
    database.close();
  });

  test("search ranks matches, respects category, project, expiry, and deletion", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const projects = new ProjectStore(database);
    const memory = new MemoryStore(database);
    const project = projects.create({ name: "P", path: "/tmp/p" });
    if (!project.ok) throw new Error("project");
    const projectId = project.value.id;

    const exact = memory.create({ category: "project", content: "bun test", projectId });
    const prefix = memory.create({ category: "project", content: "bun test packages", projectId });
    const contains = memory.create({ category: "project", content: "run bun test now", projectId });
    memory.create({ category: "project", content: "bun test", projectId: null });
    memory.create({ category: "user", content: "bun test habit", projectId });
    memory.create({
      category: "project",
      content: "bun test expired",
      projectId,
      expiresAt: "2000-01-01T00:00:00.000Z",
    });

    const results = memory.search("bun test", { category: "project", projectId });
    expect(results.map((m) => m.id)).toEqual([
      exact.memory.id,
      prefix.memory.id,
      contains.memory.id,
    ]);
    expect(
      memory.search("bun test", { category: "project", projectId, includeExpired: true }),
    ).toHaveLength(4);
    expect(memory.list({ category: "project", projectId })).toHaveLength(3);
    expect(memory.search("", { projectId })).toEqual([]);
    expect(memory.search("100%", { projectId })).toEqual([]);

    expect(memory.delete(exact.memory.id)).toBe(true);
    expect(memory.get(exact.memory.id)).toBeUndefined();
    database.close();
  });
});

describe("audit, tool calls, checkpoints", () => {
  test("SqliteAuditLog stores and lists entries newest first", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const audit = new SqliteAuditLog(database);
    audit.record({
      tool: "read_file",
      action: "read",
      target: "README.md",
      decision: "allow",
      code: "mode_allow",
      reason: "Reads inside the workspace are allowed.",
      outcome: "ok",
      durationMs: 3,
      timestamp: "2026-01-01T00:00:00.000Z",
    });
    audit.record({
      tool: "run_command",
      action: "execute",
      target: "sudo ls",
      decision: "deny",
      code: "dangerous_command",
      reason: "sudo can change system state",
      outcome: "denied",
      timestamp: "2026-01-02T00:00:00.000Z",
    });
    const entries = audit.list();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.tool).toBe("run_command");
    expect(entries[0]?.decision).toBe("deny");
    expect(entries[1]?.durationMs).toBe(3);
    expect(audit.count()).toBe(2);
    database.close();
  });

  test("ToolCallStore records execution history per session", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const sessions = new SessionStore(database);
    const session = sessions.create();
    const calls = new ToolCallStore(database);
    calls.record({
      sessionId: session.id,
      tool: "read_file",
      arguments: { path: "a" },
      outcome: "ok",
      durationMs: 5,
    });
    calls.record({ tool: "run_command", arguments: { command: "ls" }, outcome: "denied" });
    expect(calls.list({ sessionId: session.id })).toHaveLength(1);
    expect(calls.list()).toHaveLength(2);
    expect(calls.list({ sessionId: session.id })[0]?.arguments).toBe('{"path":"a"}');
    database.close();
  });

  test("CheckpointStore saves and returns the latest state", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    const sessions = new SessionStore(database);
    const session = sessions.create();
    const checkpoints = new CheckpointStore(database);
    checkpoints.save(session.id, { step: 1, done: false });
    const second = checkpoints.save(session.id, { step: 2, done: true });
    expect(checkpoints.latest(session.id)).toEqual(second);
    expect(checkpoints.list(session.id)).toHaveLength(2);
    expect(checkpoints.delete(second.id)).toBe(true);
    const latest = checkpoints.latest(session.id);
    expect((latest?.state as { step?: number } | undefined)?.step).toBe(1);
    database.close();
  });
});

describe("backup and restore", () => {
  test("a backup restores the exact data and keeps a copy of the old database", () => {
    const dir = tempDir();
    try {
      const dbPath = join(dir, "kia.sqlite");
      const database = KiaDatabase.open({ path: dbPath });
      database.migrate();
      const settings = new SettingsStore(database);
      settings.set("before", "keep me");
      const backupPath = backupFilePath(join(dir, "backups"), new Date("2026-01-01T00:00:00Z"));
      const written = backupDatabase(database, backupPath);
      expect(existsSync(written)).toBe(true);

      // Change the data after the backup.
      settings.set("before", "changed");
      settings.set("after", "new value");
      database.close();

      const restored = restoreDatabase(dbPath, backupPath);
      expect(restored.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(restored.previousDatabaseBackup).toBeTruthy();
      expect(existsSync(restored.previousDatabaseBackup ?? "")).toBe(true);

      const reopened = KiaDatabase.open({ path: dbPath });
      reopened.migrate();
      const after = new SettingsStore(reopened);
      expect(after.get("before")).toBe("keep me");
      expect(after.get("after")).toBeUndefined();
      expect(reopened.integrityCheck()).toBe("ok");
      reopened.close();

      // The pre-restore copy still holds the newer data, so the restore can be undone.
      const previous = KiaDatabase.open({ path: restored.previousDatabaseBackup ?? dbPath });
      expect(new SettingsStore(previous).get("before")).toBe("changed");
      previous.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restore rejects a corrupt backup and leaves the current database untouched", () => {
    const dir = tempDir();
    try {
      const dbPath = join(dir, "kia.sqlite");
      const database = openMigrated(dir);
      new SettingsStore(database).set("safe", "yes");
      database.close();

      const corrupt = join(dir, "corrupt.sqlite");
      writeFileSync(corrupt, "this is not a sqlite database at all");
      expect(() => restoreDatabase(dbPath, corrupt)).toThrow(RestoreError);

      const missing = join(dir, "missing.sqlite");
      expect(() => restoreDatabase(dbPath, missing)).toThrow(RestoreError);

      const reopened = KiaDatabase.open({ path: dbPath });
      expect(new SettingsStore(reopened).get("safe")).toBe("yes");
      expect(reopened.integrityCheck()).toBe("ok");
      reopened.close();
      // No pre-restore copies were made for a rejected restore.
      expect(readdirSync(dir).filter((name) => name.includes("pre-restore"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("backup includes committed content that is still in the WAL", () => {
    const dir = tempDir();
    try {
      const dbPath = join(dir, "kia.sqlite");
      const database = KiaDatabase.open({ path: dbPath });
      database.migrate();
      new SettingsStore(database).set("wal", "value");
      const backupPath = join(dir, "wal-backup.sqlite");
      backupDatabase(database, backupPath);
      // Do not close the live database first: the backup must still be complete.
      const copy = KiaDatabase.open({ path: backupPath });
      expect(new SettingsStore(copy).get("wal")).toBe("value");
      expect(copy.integrityCheck()).toBe("ok");
      copy.close();
      database.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
