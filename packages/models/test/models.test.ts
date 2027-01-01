import { describe, expect, test } from "bun:test";
import type { ModelInfo } from "@kia/providers";
import {
  estimateModelMemory,
  fitModel,
  formatBytes,
  type HardwareInfo,
  memoryBudget,
  PROFILES,
  parseParameterBillions,
} from "../src/index.ts";

const GIB = 1024 ** 3;

const m3: HardwareInfo = {
  platform: "darwin",
  arch: "arm64",
  cpuModel: "Apple M3",
  cpuCount: 8,
  totalMemoryBytes: 16 * GIB,
  freeMemoryBytes: 10 * GIB,
  availableDiskBytes: 300 * GIB,
};

function fakeModel(id: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    id,
    provider: "fake",
    parameterSize: "7.6B",
    sizeBytes: 4.7e9,
    contextWindow: 32768,
    supportsTools: true,
    supportsVision: false,
    supportsEmbedding: false,
    supportsStreaming: true,
    ...overrides,
  };
}

describe("profiles and fit", () => {
  test("memory budget leaves room for the OS and follows the profile share", () => {
    // 16 GB: low and balanced reserve 6 GB, high reserves 4 GB.
    expect(memoryBudget(16 * GIB, "low")).toBe(Math.floor(10 * GIB * 0.5));
    expect(memoryBudget(16 * GIB, "balanced")).toBe(Math.floor(10 * GIB * 0.6));
    expect(memoryBudget(16 * GIB, "high")).toBe(Math.floor(12 * GIB * 0.75));
    // A machine below the reserve gets no budget, never a negative one.
    expect(memoryBudget(4 * GIB, "balanced")).toBe(0);
    expect(PROFILES.balanced.maxModelFraction).toBeLessThanOrEqual(1);
  });

  test("parameter size parsing handles B, M, and missing text", () => {
    expect(parseParameterBillions("7.6B")).toBe(7.6);
    expect(parseParameterBillions("270M")).toBeCloseTo(0.27, 5);
    expect(parseParameterBillions("llama 3.2 3B")).toBe(3);
    expect(parseParameterBillions(undefined)).toBeUndefined();
    expect(parseParameterBillions("unknown")).toBeUndefined();
  });

  test("estimate grows with weights and context", () => {
    const small = estimateModelMemory(
      fakeModel("m", { parameterSize: "1.5B", sizeBytes: 1.2e9 }),
      2048,
    );
    const big = estimateModelMemory(fakeModel("m", { parameterSize: "14B", sizeBytes: 9e9 }), 2048);
    expect(small).toBeGreaterThan(1.2e9);
    expect(big).toBeGreaterThan(small);
    const long = estimateModelMemory(fakeModel("m"), 8192);
    const short = estimateModelMemory(fakeModel("m"), 1024);
    expect(long).toBeGreaterThan(short);
  });

  test("a 7-8B model fits balanced on 16 GB; a 32B model does not", () => {
    const sevenB = fitModel(fakeModel("qwen2.5-coder:7b"), m3.totalMemoryBytes, "balanced");
    expect(sevenB.status).toBe("good");
    expect(sevenB.reasons[0]).toContain("Fits");
    const thirtyTwoB = fitModel(
      fakeModel("qwen2.5-coder:32b", { parameterSize: "32B", sizeBytes: 20e9 }),
      m3.totalMemoryBytes,
      "balanced",
    );
    expect(thirtyTwoB.status).toBe("no");
    expect(thirtyTwoB.reasons[0]).toContain("budget");
  });

  test("a model near the budget is tight, and a small machine refuses everything", () => {
    const budget = memoryBudget(16 * GIB, "balanced");
    const params = 7;
    const sizeFor = (fraction: number) => Math.floor((budget * fraction - 4096 * 32 * 1024) / 1.15);
    const tightModel = fakeModel("tight", {
      parameterSize: `${params}B`,
      sizeBytes: sizeFor(0.95),
    });
    expect(fitModel(tightModel, 16 * GIB, "balanced").status).toBe("tight");
    const tiny = fitModel(fakeModel("anything"), 4 * GIB, "balanced");
    expect(tiny.status).toBe("no");
    expect(tiny.budgetBytes).toBe(0);
  });

  test("formatBytes prints readable sizes", () => {
    expect(formatBytes(5 * GIB)).toBe("5.0 GB");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(Number.NaN)).toBe("?");
  });
});
