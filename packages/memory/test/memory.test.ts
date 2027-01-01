import { describe, expect, test } from "bun:test";
import { KiaDatabase, MemoryStore, SettingsStore } from "@kia/storage";
import {
  extractMemories,
  getExtractionMode,
  isMemoryExtractionMode,
  looksLikeSecret,
  pendingCandidates,
  saveMemories,
  setExtractionMode,
} from "../src/index.ts";

function setup(): { database: KiaDatabase; store: MemoryStore; cleanup: () => void } {
  const database = KiaDatabase.open({ path: ":memory:" });
  database.migrate();
  return {
    database,
    store: new MemoryStore(database),
    cleanup: () => database.close(),
  };
}

describe("extractMemories", () => {
  test("finds English identity and preference statements", () => {
    const found = extractMemories(
      [
        { role: "user", content: "Hi. My name is Ali. I prefer dark mode and short answers." },
        { role: "assistant", content: "I prefer to keep your secrets safe." },
      ],
      { sessionId: "s1" },
    );
    expect(found.map((c) => c.content)).toEqual([
      "My name is Ali.",
      "I prefer dark mode and short answers.",
    ]);
    expect(found[0]?.category).toBe("user");
    expect(found[0]?.confidence).toBe(0.8);
    expect(found[0]?.rule).toBe("identity-en");
    expect(found[0]?.source).toBe("conversation:s1");
  });

  test("finds Persian statements with or without zero-width non-joiner", () => {
    const found = extractMemories([
      {
        role: "user",
        content: "اسم من سارا است. من ترجیح می‌دهم فارسی جواب بگیرم. من معمولا صبح کار میکنم.",
      },
    ]);
    expect(found).toHaveLength(3);
    expect(found.map((c) => c.category)).toEqual(["user", "user", "user"]);
    expect(found[0]?.rule).toBe("identity-fa");
    expect(found[1]?.rule).toBe("preference-fa");
    expect(found[2]?.rule).toBe("habit-fa");
    expect(found[0]?.source).toBe("conversation");
  });

  test("recognizes explicit remember requests as knowledge", () => {
    const found = extractMemories([
      { role: "user", content: "Remember that the staging port is 8080." },
      { role: "user", content: "یادت باشه که سرور تست روی پورت 9000 است" },
    ]);
    expect(found.map((c) => c.category)).toEqual(["knowledge", "knowledge"]);
    expect(found[1]?.rule).toBe("remember-fa");
  });

  test("ignores questions, short text, other roles, and very long sentences", () => {
    const long = `I prefer ${"a".repeat(300)}`;
    const found = extractMemories([
      { role: "user", content: "Do you remember my name?" },
      { role: "user", content: "یادت باشه؟" },
      { role: "user", content: "سلام" },
      { role: "user", content: long },
      { role: "assistant", content: "I always remember your name." },
      { role: "tool", content: "I prefer tool output." },
    ]);
    expect(found).toEqual([]);
  });

  test("skips text that looks like a secret", () => {
    const found = extractMemories([
      { role: "user", content: "Remember my api key: abc12345" },
      { role: "user", content: "My password = hunter2" },
      { role: "user", content: "رمزم: secret123" },
      { role: "user", content: "My token is ghp_1234567890abcd" },
    ]);
    expect(found).toEqual([]);
  });

  test("removes duplicate candidates from the same message", () => {
    const found = extractMemories([
      { role: "user", content: "I prefer tea. I prefer tea." },
      { role: "user", content: "i prefer tea." },
    ]);
    expect(found).toHaveLength(1);
  });
});

describe("looksLikeSecret", () => {
  test("detects common credential shapes", () => {
    expect(looksLikeSecret("password: hunter2")).toBe(true);
    expect(looksLikeSecret("token=abcdef123456")).toBe(true);
    expect(looksLikeSecret("sk-abcdefghijklmnop")).toBe(true);
    expect(looksLikeSecret("ghp_1234567890abcdef")).toBe(true);
    expect(looksLikeSecret("AKIAABCDEFGHIJKLMNOP")).toBe(true);
    expect(looksLikeSecret("-----BEGIN RSA PRIVATE KEY-----")).toBe(true);
    expect(looksLikeSecret("رمز: ۱۲۳۴۵")).toBe(true);
  });

  test("allows ordinary statements", () => {
    expect(looksLikeSecret("My name is Ali.")).toBe(false);
    expect(looksLikeSecret("I prefer dark mode.")).toBe(false);
    expect(looksLikeSecret("اسم من سارا است.")).toBe(false);
  });
});

describe("pendingCandidates and saveMemories", () => {
  test("pendingCandidates skips memories already stored", () => {
    const fx = setup();
    try {
      fx.store.create({ category: "user", content: "My name is Ali.", source: "manual" });
      const pending = pendingCandidates(
        fx.store,
        [{ role: "user", content: "My name is Ali. I prefer tea." }],
        { sessionId: "s1" },
      );
      expect(pending.map((c) => c.content)).toEqual(["I prefer tea."]);
    } finally {
      fx.cleanup();
    }
  });

  test("saveMemories stores new candidates and reports duplicates and secrets", () => {
    const fx = setup();
    try {
      const candidates = extractMemories([
        { role: "user", content: "I prefer tea. Remember port 8080." },
      ]);
      const first = saveMemories(fx.store, candidates, { projectId: null });
      expect(first.saved).toHaveLength(2);
      expect(first.duplicates).toEqual([]);
      expect(first.saved[0]?.source).toBe("conversation");
      expect(first.saved[0]?.confidence).toBe(0.7);
      expect(fx.store.sources(first.saved[0]?.id ?? "")).toEqual(["conversation"]);

      const second = saveMemories(fx.store, candidates);
      expect(second.saved).toEqual([]);
      expect(second.duplicates).toHaveLength(2);

      const injected = saveMemories(fx.store, [
        {
          content: "My password: hunter2",
          category: "user",
          confidence: 0.9,
          rule: "manual",
          source: "test",
        },
      ]);
      expect(injected.saved).toEqual([]);
      expect(injected.rejected).toHaveLength(1);
    } finally {
      fx.cleanup();
    }
  });

  test("MemoryStore.has respects category and project", () => {
    const fx = setup();
    try {
      fx.store.create({ category: "user", content: "I prefer tea.", source: "manual" });
      expect(fx.store.has("user", "  i   prefer TEA. ")).toBe(true);
      expect(fx.store.has("knowledge", "I prefer tea.")).toBe(false);
      expect(fx.store.has("user", "I prefer tea.", "project-1")).toBe(false);
      expect(fx.store.has("user", "   ")).toBe(false);
    } finally {
      fx.cleanup();
    }
  });
});

describe("extraction mode setting", () => {
  test("defaults to ask, saves valid modes, and rejects bad values", () => {
    const database = KiaDatabase.open({ path: ":memory:" });
    database.migrate();
    try {
      const settings = new SettingsStore(database);
      expect(getExtractionMode(settings)).toBe("ask");
      expect(isMemoryExtractionMode("auto")).toBe(true);
      expect(isMemoryExtractionMode("always")).toBe(false);
      setExtractionMode(settings, "off");
      expect(getExtractionMode(settings)).toBe("off");
      setExtractionMode(settings, "auto");
      expect(getExtractionMode(settings)).toBe("auto");
      expect(() => setExtractionMode(settings, "always" as never)).toThrow(
        "Unknown memory extraction mode",
      );
      settings.set("memory.extraction", "bogus");
      expect(getExtractionMode(settings)).toBe("ask");
    } finally {
      database.close();
    }
  });
});
