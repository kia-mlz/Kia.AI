import type { ModelInfo } from "@kia/providers";
import { formatBytes } from "./hardware.ts";
import { memoryBudget, PROFILES, type ResourceProfile } from "./profiles.ts";

export type FitStatus = "good" | "tight" | "no";

export interface FitReport {
  status: FitStatus;
  modelId: string;
  /** Estimated memory for weights, overhead, and the KV cache. */
  estimatedMemoryBytes: number;
  /** What the selected profile allows on this machine. */
  budgetBytes: number;
  profile: ResourceProfile;
  reasons: string[];
}

const DEFAULT_PARAMS_BILLIONS = 7;
const Q4_BYTES_PER_PARAM = 0.56;
const KV_BYTES_PER_TOKEN_PER_7B = 32 * 1024;

/**
 * Estimate the memory a model needs: quantized weights (from the file size
 * when known), runtime overhead, and a KV cache for a 4096-token context.
 * This is a planning estimate, not a measurement. The report says so.
 */
export function estimateModelMemory(model: ModelInfo, contextTokens = 4096): number {
  const paramsB = parseParameterBillions(model.parameterSize) ?? DEFAULT_PARAMS_BILLIONS;
  const weights =
    model.sizeBytes && model.sizeBytes > 0 ? model.sizeBytes : paramsB * 1e9 * Q4_BYTES_PER_PARAM;
  const overhead = weights * 0.15;
  const kvPerToken = KV_BYTES_PER_TOKEN_PER_7B * (paramsB / 7);
  const kv = Math.min(contextTokens, model.contextWindow ?? contextTokens) * kvPerToken;
  return Math.ceil(weights + overhead + kv);
}

/** Report whether a model fits the memory budget of a profile. */
export function fitModel(
  model: ModelInfo,
  totalMemoryBytes: number,
  profile: ResourceProfile,
): FitReport {
  const budgetBytes = memoryBudget(totalMemoryBytes, profile);
  const estimated = estimateModelMemory(model);
  const reasons: string[] = [];
  let status: FitStatus = "good";
  if (budgetBytes <= 0) {
    status = "no";
    reasons.push(
      `Memory is too small for the ${PROFILES[profile].label} profile (reserve ${formatBytes(PROFILES[profile].reserveBytes)}).`,
    );
  } else if (estimated > budgetBytes) {
    status = "no";
    reasons.push(
      `Needs about ${formatBytes(estimated)}; the ${PROFILES[profile].label} budget is ${formatBytes(budgetBytes)}.`,
    );
  } else if (estimated > budgetBytes * 0.9) {
    status = "tight";
    reasons.push(
      `Needs about ${formatBytes(estimated)} of a ${formatBytes(budgetBytes)} budget. Close to the limit; use a small context.`,
    );
  } else {
    reasons.push(`Fits: about ${formatBytes(estimated)} of a ${formatBytes(budgetBytes)} budget.`);
  }
  return {
    status,
    modelId: model.id,
    estimatedMemoryBytes: estimated,
    budgetBytes,
    profile,
    reasons,
  };
}

/**
 * Parse strings such as "7.6B", "1.5b", "270M", or "8x7B" into billions.
 * Returns undefined when the text does not look like a parameter count.
 */
export function parseParameterBillions(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const cleaned = text.trim().toLowerCase();
  const match = /(\d+(?:\.\d+)?)\s*([bm])/.exec(cleaned);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return match[2] === "m" ? value / 1000 : value;
}
