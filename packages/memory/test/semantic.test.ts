import { describe, expect, test } from "bun:test";
import { FakeProvider } from "@kia/providers";
import { KiaDatabase, MemoryEmbeddingStore, MemoryStore, SettingsStore } from "@kia/storage";
import {
  cosineSimilarity,
  DEFAULT_EMBEDDING_MODEL,
  getEmbeddingModel,
  indexMemories,
  semanticSearch,
  setEmbeddingModel,
} from "../src/index.ts";

function setup(): {
  database: KiaDatabase;
  memories: MemoryStore;
  embeddings: MemoryEmbeddingStore;
  cleanup: () => void;
} {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  return {
    database,
    memories: new MemoryStore(database),
    embeddings: new MemoryEmbeddingStore(database),
    cleanup: () => database.close(),
  };
}

describe("cosineSimilarity", () => {
  test("scores identical, orthogonal, opposite, and invalid vectors", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 6);
    expect(cosineSimilarity([2, 0], [3, 0])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);
    expect(cosineSimilarity([0, 0], [0, 0])).toBe(0);
  });
});

describe("indexMemories", () => {
  test("embeds missing memories once and skips up-to-date ones", async () => {
    const fx = setup();
    try {
      const a = fx.memories.create({ category: "user", content: "I prefer Persian answers." });
      const b = fx.memories.create({ category: "user", content: "I like green tea." });
      const provider = new FakeProvider();

      const first = await indexMemories(provider, fx.embeddings, fx.memories, {
        model: "embed-m",
      });
      expect(first.ok).toBe(true);
      if (first.ok) expect(first.value).toEqual({ embedded: 2, skipped: 0 });
      expect(fx.embeddings.get(a.memory.id)?.model).toBe("embed-m");
      expect(fx.embeddings.get(b.memory.id)?.dimensions).toBe(16);
      expect(provider.embedRequests).toHaveLength(1);
      expect([...(provider.embedRequests[0]?.input ?? [])].sort()).toEqual([
        "I like green tea.",
        "I prefer Persian answers.",
      ]);

      const second = await indexMemories(provider, fx.embeddings, fx.memories, {
        model: "embed-m",
      });
      expect(second.ok).toBe(true);
      if (second.ok) expect(second.value).toEqual({ embedded: 0, skipped: 2 });
      expect(provider.embedRequests).toHaveLength(1);

      // A different model rebuilds every vector.
      const other = await indexMemories(provider, fx.embeddings, fx.memories, {
        model: "embed-m-2",
      });
      expect(other.ok).toBe(true);
      if (other.ok) expect(other.value).toEqual({ embedded: 2, skipped: 0 });
      expect(fx.embeddings.get(a.memory.id)?.model).toBe("embed-m-2");
    } finally {
      fx.cleanup();
    }
  });

  test("batches requests and respects the category filter", async () => {
    const fx = setup();
    try {
      fx.memories.create({ category: "user", content: "one" });
      fx.memories.create({ category: "user", content: "two" });
      fx.memories.create({ category: "user", content: "three" });
      fx.memories.create({ category: "project", content: "project fact" });
      const provider = new FakeProvider();
      const result = await indexMemories(provider, fx.embeddings, fx.memories, {
        model: "embed-m",
        category: "user",
        batchSize: 2,
      });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.embedded).toBe(3);
      expect(provider.embedRequests.map((r) => r.input.length)).toEqual([2, 1]);
      expect(fx.embeddings.count()).toBe(3);
    } finally {
      fx.cleanup();
    }
  });

  test("returns the provider error and saves nothing when embedding fails", async () => {
    const fx = setup();
    try {
      fx.memories.create({ category: "user", content: "I prefer tea." });
      const provider = new FakeProvider([], {
        healthy: false,
      });
      const result = await indexMemories(provider, fx.embeddings, fx.memories, {
        model: "embed-m",
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("provider_unavailable");
      expect(fx.embeddings.count()).toBe(0);
    } finally {
      fx.cleanup();
    }
  });
});

describe("semanticSearch", () => {
  test("ranks stored memories by meaning and ignores other models", async () => {
    const fx = setup();
    try {
      const persian = fx.memories.create({
        category: "user",
        content: "I prefer Persian answers.",
      });
      const tea = fx.memories.create({ category: "user", content: "I like green tea." });
      const name = fx.memories.create({ category: "user", content: "My name is Ali." });
      const provider = new FakeProvider();
      await indexMemories(provider, fx.embeddings, fx.memories, { model: "embed-m" });

      const hits = await semanticSearch(
        provider,
        fx.embeddings,
        fx.memories,
        "persian language answers",
        { model: "embed-m" },
      );
      expect(hits.ok).toBe(true);
      if (!hits.ok) return;
      expect(hits.value[0]?.memory.id).toBe(persian.memory.id);
      expect(hits.value[0]?.score).toBeGreaterThan(0);
      expect(hits.value.map((h) => h.memory.id)).toContain(tea.memory.id);
      expect(hits.value.map((h) => h.memory.id)).toContain(name.memory.id);

      // Vectors from a different model are not compared.
      const otherModel = await semanticSearch(
        provider,
        fx.embeddings,
        fx.memories,
        "persian language answers",
        { model: "other-model" },
      );
      expect(otherModel).toEqual({ ok: true, value: [] });

      // An empty query makes no request and finds nothing.
      const before = provider.embedRequests.length;
      expect(
        await semanticSearch(provider, fx.embeddings, fx.memories, "  ", { model: "embed-m" }),
      ).toEqual({
        ok: true,
        value: [],
      });
      expect(provider.embedRequests).toHaveLength(before);
    } finally {
      fx.cleanup();
    }
  });

  test("applies limit, minScore, and category filters", async () => {
    const fx = setup();
    try {
      const persian = fx.memories.create({
        category: "user",
        content: "I prefer Persian answers.",
      });
      const project = fx.memories.create({
        category: "project",
        content: "The project uses Persian docs.",
      });
      const provider = {
        id: "stub",
        embed: async (request: { input: string[] }) => ({
          ok: true as const,
          value: request.input.map((text: string) =>
            text.includes("prefer") || text === "query" ? [1, 0] : [0.9, 0.1],
          ),
        }),
      };
      await indexMemories(provider, fx.embeddings, fx.memories, { model: "embed-m" });
      const hits = await semanticSearch(provider, fx.embeddings, fx.memories, "query", {
        model: "embed-m",
        category: "user",
      });
      expect(hits.ok).toBe(true);
      if (hits.ok) {
        expect(hits.value.map((h) => h.memory.id)).toEqual([persian.memory.id]);
        expect(hits.value[0]?.score).toBeCloseTo(1, 5);
      }
      const limited = await semanticSearch(provider, fx.embeddings, fx.memories, "query", {
        model: "embed-m",
        limit: 1,
      });
      expect(limited.ok).toBe(true);
      if (limited.ok) expect(limited.value).toHaveLength(1);

      const high = await semanticSearch(provider, fx.embeddings, fx.memories, "query", {
        model: "embed-m",
        minScore: 0.999,
      });
      expect(high.ok).toBe(true);
      if (high.ok) {
        expect(high.value.map((h) => h.memory.id)).toEqual([persian.memory.id]);
        expect(high.value.map((h) => h.memory.id)).not.toContain(project.memory.id);
      }
    } finally {
      fx.cleanup();
    }
  });

  test("skips memories without a vector and returns provider errors", async () => {
    const fx = setup();
    try {
      const indexed = fx.memories.create({ category: "user", content: "I like tea." });
      fx.memories.create({ category: "user", content: "Not indexed yet." });
      fx.embeddings.set(indexed.memory.id, "embed-m", [1, 0]);
      const provider = new FakeProvider([], { embeddings: [[[1, 0]]] });
      const hits = await semanticSearch(provider, fx.embeddings, fx.memories, "tea", {
        model: "embed-m",
      });
      expect(hits.ok).toBe(true);
      if (hits.ok) expect(hits.value.map((h) => h.memory.id)).toEqual([indexed.memory.id]);

      const failing = new FakeProvider([], { healthy: false });
      const failed = await semanticSearch(failing, fx.embeddings, fx.memories, "tea", {
        model: "embed-m",
      });
      expect(failed.ok).toBe(false);
      if (!failed.ok) expect(failed.error.code).toBe("provider_unavailable");
    } finally {
      fx.cleanup();
    }
  });
});

describe("keyword search stays unchanged", () => {
  test("MemoryStore.search still finds literal keyword matches", () => {
    const fx = setup();
    try {
      const memory = fx.memories.create({
        category: "user",
        content: "I prefer Persian answers.",
      });
      fx.memories.create({ category: "user", content: "I like green tea." });
      const results = fx.memories.search("persian");
      expect(results.map((m) => m.id)).toEqual([memory.memory.id]);
      expect(fx.memories.search("nothing-like-it")).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });
});

describe("embedding model setting", () => {
  test("uses a default model, saves a chosen model, and rejects empty names", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    try {
      const settings = new SettingsStore(database);
      expect(getEmbeddingModel(settings)).toBe(DEFAULT_EMBEDDING_MODEL);
      setEmbeddingModel(settings, "  mxbai-embed-large  ");
      expect(getEmbeddingModel(settings)).toBe("mxbai-embed-large");
      settings.set("memory.embeddingModel", "   ");
      expect(getEmbeddingModel(settings)).toBe(DEFAULT_EMBEDDING_MODEL);
      expect(getEmbeddingModel(settings, "fallback-model")).toBe("fallback-model");
      expect(() => setEmbeddingModel(settings, "  ")).toThrow("empty");
    } finally {
      database.close();
    }
  });
});
