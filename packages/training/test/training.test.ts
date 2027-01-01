import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  convertExport,
  parseExportJsonl,
  Trainer,
  TrainerError,
  trainerPaths,
  writeMlxData,
} from "../src/index.ts";

function makeHome(): string {
  return mkdtempSync(join(tmpdir(), "kia-training-"));
}

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body as ReadableStream<Uint8Array>;
}

describe("dataset conversion", () => {
  test("parses export rows and skips unusable records", () => {
    const content = [
      JSON.stringify({ text: "KiaDot is a local AI assistant." }),
      JSON.stringify({
        messages: [
          { role: "user", content: "What is KiaDot?" },
          { role: "assistant", content: "A local AI assistant." },
        ],
      }),
      JSON.stringify({ prompt: "Capital of France?", completion: "Paris." }),
      JSON.stringify({ text: "   " }),
      "",
    ].join("\n");
    const parsed = parseExportJsonl(content);
    expect(parsed.records).toHaveLength(3);
    expect(parsed.skipped).toBe(1);
  });

  test("bad JSON reports the line number", () => {
    expect(() => parseExportJsonl('{"text":"ok"}\nnot json\n')).toThrow(TrainerError);
    try {
      parseExportJsonl('{"text":"ok"}\nnot json\n');
    } catch (cause) {
      expect((cause as TrainerError).message).toContain("Line 2");
    }
  });

  test("chat format turns every row into a messages row", () => {
    const split = convertExport([
      { text: "KiaDot stores data in ~/.kia." },
      {
        messages: [
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
        ],
      },
      { prompt: "Q", completion: "A" },
    ]);
    expect(split.format).toBe("chat");
    expect(split.rows).toBe(3);
    expect(split.train + split.valid).toBe(3);
    for (const row of [...split.trainRows, ...split.validRows]) {
      expect("messages" in row).toBe(true);
      if ("messages" in row) {
        expect(row.messages).toHaveLength(2);
        expect(row.messages[0]?.role).toBe("user");
        expect(row.messages[1]?.role).toBe("assistant");
      }
    }
  });

  test("text format uses plain text rows and a deterministic split", () => {
    const records = Array.from({ length: 10 }, (_, index) => ({
      text: `Reference sentence number ${index}.`,
    }));
    const first = convertExport(records, { format: "text" });
    const second = convertExport(records, { format: "text" });
    expect(first.train).toBe(9);
    expect(first.valid).toBe(1);
    expect(first.trainRows).toEqual(second.trainRows);
    expect(first.validRows).toEqual(second.validRows);
    for (const row of first.trainRows) {
      expect("text" in row).toBe(true);
    }
  });

  test("small datasets keep every row in train and write no valid file", () => {
    const home = makeHome();
    try {
      const split = convertExport([{ text: "Only row" }, { text: "Second row" }]);
      expect(split.train).toBe(2);
      expect(split.valid).toBe(0);
      const files = writeMlxData(join(home, "data"), split);
      expect(files.validPath).toBeNull();
      expect(readFileSync(files.trainPath, "utf8").trim().split("\n")).toHaveLength(2);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an empty dataset is rejected", () => {
    expect(() => convertExport([])).toThrow(TrainerError);
  });
});

interface RecordedCommand {
  command: string[];
  cwd?: string;
}

/**
 * Fake spawn: records commands. A scripted handler decides the exit code and
 * can create files to simulate outputs of mlx_lm.lora / fuse / converter.
 */
function makeFakeSpawn(
  commands: RecordedCommand[],
  handler: (command: string[], cwd?: string) => { code: number; stdout?: string },
) {
  return (command: string[], options: { cwd?: string }) => {
    commands.push({ command, ...(options.cwd ? { cwd: options.cwd } : {}) });
    const outcome = handler(command, options.cwd);
    return {
      stdout: streamOf(outcome.stdout ?? ""),
      stderr: streamOf(""),
      exited: Promise.resolve(outcome.code),
    };
  };
}

// The MLX trainer supports only macOS on Apple Silicon. Tests inject a
// matching platform so they run on every CI operating system.
const MLX_PLATFORM = { platform: "darwin", arch: "arm64" };

describe("Trainer", () => {
  test("prepare turns an export file into MLX train/valid files", () => {
    const home = makeHome();
    try {
      const exportFile = join(home, "export.jsonl");
      const rows = [
        ...Array.from({ length: 6 }, (_, i) => ({ text: `Knowledge chunk ${i}` })),
        {
          messages: [
            { role: "user", content: "سلام" },
            { role: "assistant", content: "سلام، چطور کمکت کنم؟" },
          ],
        },
      ];
      writeFileSync(exportFile, rows.map((row) => JSON.stringify(row)).join("\n"));
      const trainer = new Trainer({ home, spawn: makeFakeSpawn([], () => ({ code: 0 })) });
      const result = trainer.prepare(exportFile, { name: "docs" });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.run.id).toBe("docs");
      expect(result.run.rows.train + result.run.rows.valid).toBe(7);
      expect(result.run.rows.valid).toBe(1);
      expect(existsSync(join(result.run.dataDir, "train.jsonl"))).toBe(true);
      expect(existsSync(join(result.run.dataDir, "valid.jsonl"))).toBe(true);
      const line = JSON.parse(
        readFileSync(join(result.run.dataDir, "train.jsonl"), "utf8").split("\n")[0] ?? "{}",
      ) as { messages?: unknown };
      expect(Array.isArray(line.messages)).toBe(true);
      expect(trainer.list().map((run) => run.id)).toEqual(["docs"]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("prepare rejects a missing or broken file", () => {
    const home = makeHome();
    try {
      const trainer = new Trainer({ home, spawn: makeFakeSpawn([], () => ({ code: 0 })) });
      const missing = trainer.prepare(join(home, "nope.jsonl"));
      expect(missing.ok).toBe(false);
      if (!missing.ok) expect(missing.error.code).toBe("missing_dataset");
      const brokenFile = join(home, "broken.jsonl");
      writeFileSync(brokenFile, "{not json}\n");
      const broken = trainer.prepare(brokenFile);
      expect(broken.ok).toBe(false);
      if (!broken.ok) expect(broken.error.code).toBe("invalid_dataset");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("setup needs consent and rejects unsupported platforms", async () => {
    const home = makeHome();
    try {
      const trainer = new Trainer({ home, spawn: makeFakeSpawn([], () => ({ code: 0 })) });
      const refused = await trainer.setup({ confirmed: false });
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.error.code).toBe("consent_required");
      const linux = new Trainer({
        home,
        platform: { platform: "linux", arch: "x64" },
        spawn: makeFakeSpawn([], () => ({ code: 0 })),
      });
      const unsupported = await linux.setup({ confirmed: true });
      expect(unsupported.ok).toBe(false);
      if (!unsupported.ok) expect(unsupported.error.code).toBe("unsupported_platform");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("setup creates the venv, installs mlx-lm, and clones GGUF tools", async () => {
    const home = makeHome();
    try {
      const paths = trainerPaths(home);
      const commands: RecordedCommand[] = [];
      let mlxInstalled = false;
      const spawn = makeFakeSpawn(commands, (command) => {
        if (command[0] === "uv" && command[1] === "venv") {
          writeFileSync(join(home, "venv-call"), "x");
          return { code: 0 };
        }
        if (command[1] === "-c") {
          return mlxInstalled ? { code: 0, stdout: "0.32.2\n" } : { code: 1 };
        }
        if (command.includes("mlx-lm[train]")) {
          mlxInstalled = true;
          return { code: 0 };
        }
        if (command[0] === "git") {
          mkdirSync(paths.llamaDir, { recursive: true });
          writeFileSync(paths.converterPath, "# converter\n");
          return { code: 0 };
        }
        return { code: 0 };
      });
      // The fake venv Python is created by the test when the venv is made.
      const fakePython = join(home, "fake-python");
      writeFileSync(fakePython, "#!/bin/sh\n");
      const trainer = new Trainer({
        home,
        platform: MLX_PLATFORM,
        pythonPath: fakePython,
        uvPath: "uv",
        gitPath: "git",
        spawn,
      });
      const result = await trainer.setup({ confirmed: true });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.status.mlxLmVersion).toBe("0.32.2");
      expect(result.status.ggufTools).toBe(true);
      const install = commands.find((item) => item.command.includes("mlx-lm[train]"));
      expect(install).toBeDefined();
      expect(install?.command).toContain("uv");
      const clone = commands.find((item) => item.command[0] === "git");
      expect(clone?.command).toContain("--branch");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("start trains with mlx_lm.lora, logs output, and saves the adapter", async () => {
    const home = makeHome();
    try {
      const exportFile = join(home, "export.jsonl");
      writeFileSync(exportFile, JSON.stringify({ text: "Kia learns from projects." }));
      const commands: RecordedCommand[] = [];
      const fakePython = join(home, "fake-python");
      writeFileSync(fakePython, "#!/bin/sh\n");
      const spawn = makeFakeSpawn(commands, (command) => {
        if (command[1] === "-c") return { code: 0, stdout: "0.32.2\n" };
        if (command.includes("mlx_lm.lora")) {
          const adapterIndex = command.indexOf("--adapter-path");
          const adapterPath = command[adapterIndex + 1];
          if (adapterPath) writeFileSync(join(adapterPath, "adapters.safetensors"), "fake");
          return { code: 0, stdout: "Iter 1: Train loss 1.23\nIter 2: Train loss 0.45\n" };
        }
        return { code: 0 };
      });
      const trainer = new Trainer({ home, platform: MLX_PLATFORM, pythonPath: fakePython, spawn });
      const lines: string[] = [];
      const result = await trainer.start({
        exportFile,
        name: "demo",
        iters: 2,
        maskPrompt: true,
        onOutput: (text) => lines.push(text),
      });
      expect(result.ok).toBe(true);
      expect(result.run?.status).toBe("trained");
      const train = commands.find((item) => item.command.includes("mlx_lm.lora"));
      expect(train?.command).toContain("--train");
      expect(train?.command).toContain("--mask-prompt");
      expect(train?.command).toContain("2");
      expect(train?.command).toContain("mlx-community/Qwen2.5-3B-Instruct-4bit");
      expect(lines.some((text) => text.includes("Train loss"))).toBe(true);
      expect(existsSync(join(trainer.paths.trainingDir, "demo", "train.log"))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("start fails clearly when the trainer is not installed", async () => {
    const home = makeHome();
    try {
      const exportFile = join(home, "export.jsonl");
      writeFileSync(exportFile, JSON.stringify({ text: "Some knowledge." }));
      const trainer = new Trainer({
        home,
        platform: MLX_PLATFORM,
        pythonPath: join(home, "missing-python"),
        spawn: makeFakeSpawn([], () => ({ code: 0 })),
      });
      const result = await trainer.start({ exportFile });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("not_installed");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("fuse merges the adapter, converts to GGUF, quantizes, and installs the model", async () => {
    const home = makeHome();
    try {
      const paths = trainerPaths(home);
      const exportFile = join(home, "export.jsonl");
      writeFileSync(exportFile, JSON.stringify({ text: "Some knowledge." }));
      const fakePython = join(home, "fake-python");
      writeFileSync(fakePython, "#!/bin/sh\n");
      const commands: RecordedCommand[] = [];
      const spawn = makeFakeSpawn(commands, (command) => {
        if (command[1] === "-c") return { code: 0, stdout: "0.32.2\n" };
        if (command.includes("mlx_lm.lora")) {
          const adapterPath = command[command.indexOf("--adapter-path") + 1];
          if (adapterPath) writeFileSync(join(adapterPath, "adapters.safetensors"), "fake");
          return { code: 0 };
        }
        if (command.includes("mlx_lm.fuse")) {
          const savePath = command[command.indexOf("--save-path") + 1];
          mkdirSync(savePath ?? home, { recursive: true });
          writeFileSync(join(savePath ?? home, "config.json"), "{}");
          return { code: 0, stdout: "Fused model saved\n" };
        }
        if (command[1]?.endsWith("convert_hf_to_gguf.py")) {
          const outfile = command[command.indexOf("--outfile") + 1];
          if (outfile) writeFileSync(outfile, "GGUF-f16");
          return { code: 0 };
        }
        if (command[0]?.endsWith("llama-quantize")) {
          writeFileSync(command[2] ?? join(home, "out.gguf"), "GGUF-q4");
          return { code: 0 };
        }
        return { code: 0 };
      });
      const trainer = new Trainer({ home, platform: MLX_PLATFORM, pythonPath: fakePython, spawn });
      const trained = await trainer.start({ exportFile, name: "fuse-demo", iters: 1 });
      expect(trained.ok).toBe(true);
      if (!trained.runId) return;
      // Install the converter and quantize binaries that fuse expects.
      mkdirSync(paths.llamaDir, { recursive: true });
      writeFileSync(paths.converterPath, "# converter\n");
      const engineDir = join(home, "engine", "llama-b13885");
      mkdirSync(engineDir, { recursive: true });
      writeFileSync(join(engineDir, "llama-quantize"), "#!/bin/sh\n");

      const fused = await trainer.fuse(trained.runId, { install: true });
      expect(fused.ok).toBe(true);
      if (!fused.ok) return;
      expect(fused.modelId).toBe(`qwen2.5-3b-instruct-ft-${trained.runId}`);
      expect(fused.ggufPath?.endsWith("model-q4_k_m.gguf")).toBe(true);
      const installed = join(home, "models", `${fused.modelId}.gguf`);
      expect(existsSync(installed)).toBe(true);
      expect(readFileSync(installed, "utf8")).toBe("GGUF-q4");
      const quantize = commands.find((item) => item.command[0]?.endsWith("llama-quantize"));
      expect(quantize?.command.at(-1)).toBe("Q4_K_M");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("fuse without GGUF tools returns a clear error", async () => {
    const home = makeHome();
    try {
      const exportFile = join(home, "export.jsonl");
      writeFileSync(exportFile, JSON.stringify({ text: "Some knowledge." }));
      const fakePython = join(home, "fake-python");
      writeFileSync(fakePython, "#!/bin/sh\n");
      const spawn = makeFakeSpawn([], (command) => {
        if (command[1] === "-c") return { code: 0, stdout: "0.32.2\n" };
        if (command.includes("mlx_lm.lora")) {
          const adapterPath = command[command.indexOf("--adapter-path") + 1];
          if (adapterPath) writeFileSync(join(adapterPath, "adapters.safetensors"), "fake");
        }
        if (command.includes("mlx_lm.fuse")) {
          const savePath = command[command.indexOf("--save-path") + 1];
          if (savePath) writeFileSync(join(savePath, "config.json"), "{}");
        }
        return { code: 0 };
      });
      const trainer = new Trainer({ home, platform: MLX_PLATFORM, pythonPath: fakePython, spawn });
      const trained = await trainer.start({ exportFile, name: "no-tools", iters: 1 });
      expect(trained.ok).toBe(true);
      if (!trained.runId) return;
      const fused = await trainer.fuse(trained.runId);
      expect(fused.ok).toBe(false);
      if (!fused.ok) expect(fused.error.code).toBe("missing_converter");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
