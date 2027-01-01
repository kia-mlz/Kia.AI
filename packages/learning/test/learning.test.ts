import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeProvider } from "@kia/providers";
import { KiaDatabase, KnowledgeStore, SessionStore, SettingsStore } from "@kia/storage";
import {
  buildKnowledgeContext,
  chunkText,
  exportTrainingData,
  htmlToText,
  indexKnowledge,
  isLearnAutoEnabled,
  LearningScheduler,
  learningCycle,
  searchKnowledge,
  setLearnAuto,
  syncSource,
} from "../src/index.ts";

function setup(): { dir: string; database: KiaDatabase; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "kia-learn-"));
  const database = KiaDatabase.open({ path: join(dir, "kia.sqlite") });
  database.migrate();
  return {
    dir,
    database,
    cleanup: () => {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("text helpers", () => {
  test("htmlToText removes scripts, tags, and decodes entities", () => {
    const text = htmlToText(
      "<html><script>evil()</script><body><h1>Title &amp; more</h1><p>Hello&nbsp;world.</p></body></html>",
    );
    expect(text).toContain("Title & more");
    expect(text).toContain("Hello world.");
    expect(text).not.toContain("evil()");
  });

  test("chunkText splits long text into bounded chunks", () => {
    const text = Array.from(
      { length: 40 },
      (_, i) => `Line ${i} about Kia.AI local knowledge.`,
    ).join("\n");
    const chunks = chunkText(text, { maxChars: 300, overlap: 50 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((chunk) => chunk.content.length <= 320)).toBe(true);
    expect(chunks.every((chunk) => chunk.contentHash.length === 64)).toBe(true);
  });
});

describe("knowledge sync", () => {
  test("syncs a project source, keeps unchanged chunks, and removes stale ones", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      writeFileSync(
        join(fx.dir, "README.md"),
        "# Kia.AI\n\nKia.AI is a local-first assistant. It runs models on your computer.",
      );
      const added = store.addSource({ kind: "project", target: fx.dir });
      expect(added.duplicate).toBe(false);
      expect(store.addSource({ kind: "project", target: fx.dir }).duplicate).toBe(true);

      const first = await syncSource(fx.database, added.source);
      expect(first.ok).toBe(true);
      expect(first.added).toBeGreaterThan(0);
      expect(store.keywordSearch("local-first").length).toBeGreaterThan(0);

      const second = await syncSource(fx.database, added.source);
      expect(second.ok).toBe(true);
      expect(second.added).toBe(0);
      expect(second.kept).toBe(first.added);

      writeFileSync(
        join(fx.dir, "README.md"),
        "# Kia.AI\n\nA brand new paragraph about continuous learning and embeddings.",
      );
      const third = await syncSource(fx.database, added.source);
      expect(third.ok).toBe(true);
      expect(third.removed).toBeGreaterThan(0);
      expect(third.added).toBeGreaterThan(0);
      expect(store.keywordSearch("continuous learning").length).toBeGreaterThan(0);
    } finally {
      fx.cleanup();
    }
  });

  test("skips secret-looking text and reports missing folders", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const secretDir = join(fx.dir, "secret");
      Bun.spawnSync(["mkdir", "-p", secretDir]);
      writeFileSync(join(secretDir, "config.md"), 'api_key = "sk-abcdefghijklmnopqrstuvwx"');
      const source = store.addSource({ kind: "project", target: secretDir });
      const result = await syncSource(fx.database, source.source);
      expect(result.ok).toBe(true);
      expect(result.added).toBe(0);
      const missing = store.addSource({ kind: "project", target: join(fx.dir, "nope") });
      const failed = await syncSource(fx.database, missing.source);
      expect(failed.ok).toBe(false);
      expect(failed.error).toContain("not found");
      expect(store.getSource(missing.source.id)?.lastError).toContain("not found");
    } finally {
      fx.cleanup();
    }
  });

  test("syncs a web page with an injected fetch", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const source = store.addSource({ kind: "web", target: "https://example.test/page" });
      const fakeFetch = (async () =>
        new Response(
          "<html><script>bad()</script><body><h1>Web title</h1><p>Useful web knowledge here.</p></body></html>",
          { headers: { "content-type": "text/html" } },
        )) as unknown as typeof fetch;
      const result = await syncSource(fx.database, source.source, { fetch: fakeFetch });
      expect(result.ok).toBe(true);
      expect(result.added).toBeGreaterThan(0);
      expect(store.keywordSearch("Useful web knowledge").length).toBeGreaterThan(0);
    } finally {
      fx.cleanup();
    }
  });

  test("syncs a GitHub repository tree and raw files", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const source = store.addSource({ kind: "github", target: "acme/demo" });
      const requested: string[] = [];
      const fakeFetch = (async (input: string | URL | Request) => {
        const url = String(input);
        requested.push(url);
        if (url === "https://api.github.com/repos/acme/demo") {
          return Response.json({ default_branch: "main" });
        }
        if (url === "https://api.github.com/repos/acme/demo/git/trees/main?recursive=1") {
          return Response.json({
            tree: [
              { path: "README.md", type: "blob", size: 40 },
              { path: "node_modules/skip.js", type: "blob", size: 40 },
              { path: "logo.png", type: "blob", size: 40 },
            ],
          });
        }
        if (url === "https://raw.githubusercontent.com/acme/demo/main/README.md") {
          return new Response("# Demo\n\nDemo repository knowledge about widgets.");
        }
        return new Response("not found", { status: 404 });
      }) as unknown as typeof fetch;
      const result = await syncSource(fx.database, source.source, { fetch: fakeFetch });
      expect(result.ok).toBe(true);
      expect(result.added).toBeGreaterThan(0);
      expect(store.keywordSearch("widgets").length).toBeGreaterThan(0);
      expect(requested.some((url) => url.includes("node_modules"))).toBe(false);
      expect(requested.some((url) => url.includes("logo.png"))).toBe(false);
    } finally {
      fx.cleanup();
    }
  });

  test("learningCycle records a run", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const source = store.addSource({
        kind: "note",
        target: "Remember that Kia uses a local engine.",
      });
      const summary = await learningCycle(fx.database);
      expect(summary.sources).toBe(1);
      expect(summary.synced).toBe(1);
      expect(summary.added).toBeGreaterThan(0);
      const runs = store.listRuns();
      expect(runs[0]?.sources).toBe(1);
      expect(runs[0]?.chunksAdded).toBe(summary.added);
      expect(store.countChunks()).toBeGreaterThan(0);
      expect(source.source.id.length).toBeGreaterThan(0);
    } finally {
      fx.cleanup();
    }
  });
});

describe("recall and export", () => {
  test("semantic recall, keyword fallback, and context formatting", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const source = store.addSource({
        kind: "note",
        target: "The deployment uses the blue pipeline.",
      });
      await syncSource(fx.database, source.source);
      expect(store.countChunks()).toBeGreaterThan(0);

      // Keyword recall works without an embedder.
      const keywordHits = await searchKnowledge(fx.database, "blue pipeline");
      expect(keywordHits.length).toBeGreaterThan(0);
      expect(keywordHits[0]?.method).toBe("keyword");

      // Semantic recall uses the embedding provider.
      const embedder = new FakeProvider([], { embeddings: [[[1, 0]], [[1, 0]]] });
      const indexed = await indexKnowledge(fx.database, embedder, { model: "m" });
      expect(indexed.ok).toBe(true);
      const semanticHits = await searchKnowledge(fx.database, "blue pipeline", {
        embedder,
        model: "m",
      });
      expect(semanticHits[0]?.method).toBe("semantic");
      expect(semanticHits[0]?.score).toBeGreaterThan(0.9);

      const context = await buildKnowledgeContext(fx.database, "blue pipeline", {
        embedder: new FakeProvider([], { embeddings: [[[1, 0]]] }),
        model: "m",
      });
      expect(context).toContain("Local knowledge recalled");
      expect(context).toContain("blue pipeline");
      expect(context).toContain("note:");
    } finally {
      fx.cleanup();
    }
  });

  test("exportTrainingData writes chunk and conversation JSONL", async () => {
    const fx = setup();
    try {
      const store = new KnowledgeStore(fx.database);
      const source = store.addSource({ kind: "note", target: "Kia keeps its knowledge locally." });
      await syncSource(fx.database, source.source);
      const sessions = new SessionStore(fx.database);
      const session = sessions.create({ title: "Chat" });
      sessions.addMessage(session.id, { role: "user", content: "What is Kia?" });
      sessions.addMessage(session.id, { role: "assistant", content: "Kia is a local assistant." });
      const file = join(fx.dir, "dataset.jsonl");
      const result = await exportTrainingData(fx.database, file);
      expect(result.chunks).toBeGreaterThan(0);
      expect(result.conversations).toBe(1);
      const lines = readFileSync(file, "utf8").trim().split("\n");
      const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(parsed.some((item) => typeof item.text === "string")).toBe(true);
      expect(
        parsed.some(
          (item) =>
            Array.isArray(item.messages) &&
            (item.messages as Array<{ content: string }>)[0]?.content === "What is Kia?",
        ),
      ).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  test("learning auto setting and scheduler tick", async () => {
    const fx = setup();
    try {
      const settings = new SettingsStore(fx.database);
      expect(isLearnAutoEnabled(settings)).toBe(false);
      setLearnAuto(settings, true);
      expect(isLearnAutoEnabled(settings)).toBe(true);
      let runs = 0;
      const scheduler = new LearningScheduler({
        intervalMs: 60_000,
        run: async () => {
          runs++;
        },
      });
      await scheduler.tick();
      expect(runs).toBe(1);
      scheduler.stop();
    } finally {
      fx.cleanup();
    }
  });
});
