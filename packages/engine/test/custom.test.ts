import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HardwareInfo } from "@kia/models";
import { EngineManager } from "../src/manager.ts";

const hardware: HardwareInfo = {
  platform: "darwin",
  arch: "arm64",
  cpuModel: "Apple M3",
  cpuCount: 10,
  totalMemoryBytes: 16 * 1024 ** 3,
  freeMemoryBytes: 8 * 1024 ** 3,
  availableDiskBytes: 200 * 1024 ** 3,
};

describe("local fine-tuned models", () => {
  test("non-catalog GGUF files are listed, resolved, and removable", async () => {
    const home = mkdtempSync(join(tmpdir(), "kia-engine-custom-"));
    try {
      mkdirSync(join(home, "models"), { recursive: true });
      const file = join(home, "models", "qwen2.5-3b-instruct-ft-demo.gguf");
      writeFileSync(file, "fine-tuned weights");
      const manager = new EngineManager({
        home,
        hardware,
        fetch: (async () => new Response("no")) as unknown as typeof fetch,
      });
      const infos = manager.installedModelInfos();
      const custom = infos.find((item) => item.id === "qwen2.5-3b-instruct-ft-demo");
      expect(custom).toBeDefined();
      expect(custom?.provider).toBe("native");
      expect(custom?.supportsEmbedding).toBe(false);
      expect(custom?.supportsTools).toBe(true);
      const installed = manager.findInstalled("qwen2.5-3b-instruct-ft-demo");
      expect(installed?.path).toBe(file);
      expect(installed?.sizeBytes).toBe(18);

      const refused = await manager.removeModel("qwen2.5-3b-instruct-ft-demo", {
        confirmed: false,
      });
      expect(refused.ok).toBe(false);
      const removed = await manager.removeModel("qwen2.5-3b-instruct-ft-demo", { confirmed: true });
      expect(removed.ok).toBe(true);
      expect(manager.findInstalled("qwen2.5-3b-instruct-ft-demo")).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
