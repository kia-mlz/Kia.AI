import { describe, expect, test } from "bun:test";
import { HELP_TEXT, parseArgs } from "../src/args.ts";

describe("train command arguments", () => {
  test("parses training flags", () => {
    const parsed = parseArgs([
      "train",
      "start",
      "data.jsonl",
      "--yes",
      "--base",
      "qwen2.5-3b-instruct",
      "--iters",
      "50",
      "--batch-size",
      "2",
      "--num-layers",
      "4",
      "--format",
      "text",
      "--mask-prompt",
      "--resume",
    ]);
    expect(parsed.error).toBeUndefined();
    expect(parsed.command).toBe("train");
    expect(parsed.positionals).toEqual(["start", "data.jsonl"]);
    expect(parsed.yes).toBe(true);
    expect(parsed.base).toBe("qwen2.5-3b-instruct");
    expect(parsed.iters).toBe(50);
    expect(parsed.batchSize).toBe(2);
    expect(parsed.numLayers).toBe(4);
    expect(parsed.datasetFormat).toBe("text");
    expect(parsed.maskPrompt).toBe(true);
    expect(parsed.resume).toBe(true);
  });

  test("parses fuse flags and rejects bad values", () => {
    const fuse = parseArgs(["train", "fuse", "demo", "--precision", "q8_0", "--install"]);
    expect(fuse.precision).toBe("q8_0");
    expect(fuse.install).toBe(true);
    expect(parseArgs(["train", "fuse", "demo", "--precision", "q2"]).error).toContain(
      "--precision",
    );
    expect(parseArgs(["train", "start", "data.jsonl", "--iters", "0"]).error).toContain("--iters");
    expect(parseArgs(["train", "setup", "--no-gguf"]).noGguf).toBe(true);
    expect(HELP_TEXT).toContain("kia train start");
    expect(HELP_TEXT).toContain("kia train fuse");
  });
});
