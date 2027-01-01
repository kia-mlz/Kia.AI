import type { SettingsStore } from "@kia/storage";

/** How conversations may create memories. */
export type MemoryExtractionMode = "off" | "ask" | "auto";

export const MEMORY_EXTRACTION_MODES: readonly MemoryExtractionMode[] = ["off", "ask", "auto"];

/** Settings key for the extraction mode. */
export const MEMORY_EXTRACTION_KEY = "memory.extraction";

export function isMemoryExtractionMode(value: unknown): value is MemoryExtractionMode {
  return value === "off" || value === "ask" || value === "auto";
}

/** Read the saved mode. Defaults to `ask`: the user sees candidates first. */
export function getExtractionMode(
  settings: SettingsStore,
  fallback: MemoryExtractionMode = "ask",
): MemoryExtractionMode {
  const value = settings.get(MEMORY_EXTRACTION_KEY);
  return isMemoryExtractionMode(value) ? value : fallback;
}

export function setExtractionMode(settings: SettingsStore, mode: MemoryExtractionMode): void {
  if (!isMemoryExtractionMode(mode)) {
    throw new Error(`Unknown memory extraction mode: ${String(mode)}`);
  }
  settings.set(MEMORY_EXTRACTION_KEY, mode);
}
