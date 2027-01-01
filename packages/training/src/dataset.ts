import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TrainerError } from "./errors.ts";

export type ExportRole = "system" | "user" | "assistant";

export interface ExportMessage {
  role: ExportRole;
  content: string;
}

export type ExportRecord =
  { text: string } | { messages: ExportMessage[] } | { prompt: string; completion: string };

export type DatasetFormat = "chat" | "text";

export interface MlxChatRow {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
}

export interface MlxTextRow {
  text: string;
}

export type MlxRow = MlxChatRow | MlxTextRow;

export interface ParsedExport {
  records: ExportRecord[];
  skipped: number;
}

export interface DatasetOptions {
  /** `chat` uses the model chat template; `text` trains on raw text. Default `chat`. */
  format?: DatasetFormat;
  /** Share of rows kept for validation when there are at least 5 rows. Default 0.1. */
  validRatio?: number;
  /** Shuffle seed so repeated runs split the same way. Default 42. */
  seed?: number;
}

export interface DatasetSplit {
  format: DatasetFormat;
  rows: number;
  train: number;
  valid: number;
  skipped: number;
  trainRows: MlxRow[];
  validRows: MlxRow[];
}

const REFERENCE_PROMPT = "متن مرجع زیر را دقیقاً به خاطر بسپار و بازگو کن:";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseMessages(value: unknown): ExportMessage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: ExportMessage[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const role = item.role;
    const content = item.content;
    if (role !== "system" && role !== "user" && role !== "assistant") return undefined;
    if (typeof content !== "string" || content.trim().length === 0) return undefined;
    out.push({ role, content: content.trim() });
  }
  return out.length > 0 ? out : undefined;
}

/** Split one line of `kia learn export` output into a typed record. */
function parseLine(value: unknown): ExportRecord | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.text === "string" && value.text.trim().length > 0) {
    return { text: value.text.trim() };
  }
  if (typeof value.prompt === "string" && typeof value.completion === "string") {
    const prompt = value.prompt.trim();
    const completion = value.completion.trim();
    if (prompt.length > 0 && completion.length > 0) return { prompt, completion };
    return undefined;
  }
  const messages = parseMessages(value.messages);
  if (!messages) return undefined;
  if (!messages.some((message) => message.role === "user")) return undefined;
  if (!messages.some((message) => message.role === "assistant")) return undefined;
  const last = [...messages].reverse().find((message) => message.role !== "system");
  if (last?.role !== "assistant") return undefined;
  return { messages };
}

/** Read a JSONL file written by `kia learn export`. Bad lines throw. */
export function parseExportJsonl(content: string): ParsedExport {
  const records: ExportRecord[] = [];
  let skipped = 0;
  const lines = content.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const text = raw.trim();
    if (text.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new TrainerError("invalid_dataset", `Line ${index + 1} is not valid JSON.`);
    }
    const record = parseLine(parsed);
    if (record) records.push(record);
    else skipped++;
  }
  return { records, skipped };
}

function toChatMessages(record: ExportRecord): MlxChatRow["messages"] | undefined {
  if ("messages" in record) {
    return record.messages.map((message) => ({ role: message.role, content: message.content }));
  }
  if ("prompt" in record) {
    return [
      { role: "user", content: record.prompt },
      { role: "assistant", content: record.completion },
    ];
  }
  return [
    { role: "user", content: REFERENCE_PROMPT },
    { role: "assistant", content: record.text },
  ];
}

function toTextRow(record: ExportRecord): string {
  if ("text" in record) return record.text;
  if ("prompt" in record) {
    return `User: ${record.prompt}\nAssistant: ${record.completion}`;
  }
  const roleLabel: Record<ExportRole, string> = {
    system: "System",
    user: "User",
    assistant: "Assistant",
  };
  return record.messages
    .map((message) => `${roleLabel[message.role]}: ${message.content}`)
    .join("\n");
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = copy[i];
    const b = copy[j];
    if (a !== undefined && b !== undefined) {
      copy[i] = b;
      copy[j] = a;
    }
  }
  return copy;
}

/**
 * Convert exported records into MLX-LM rows in one fixed format (mlx-lm
 * inspects only the first line, so chat and text rows must not be mixed).
 */
export function convertExport(
  records: readonly ExportRecord[],
  options: DatasetOptions = {},
): DatasetSplit {
  const format: DatasetFormat = options.format ?? "chat";
  const seed = options.seed ?? 42;
  let skipped = 0;
  const rows: MlxRow[] = [];
  for (const record of records) {
    if (format === "chat") {
      const messages = toChatMessages(record);
      if (!messages) {
        skipped++;
        continue;
      }
      rows.push({ messages });
    } else {
      const text = toTextRow(record);
      if (text.trim().length === 0) {
        skipped++;
        continue;
      }
      rows.push({ text });
    }
  }
  if (rows.length === 0) {
    throw new TrainerError(
      "invalid_dataset",
      "The export file has no usable training rows for this format.",
    );
  }
  const ratio = Math.min(0.5, Math.max(0, options.validRatio ?? 0.1));
  const validCount =
    rows.length >= 5 ? Math.min(rows.length - 1, Math.max(1, Math.floor(rows.length * ratio))) : 0;
  const shuffled = shuffle(rows, seededRandom(seed));
  const validRows = shuffled.slice(0, validCount);
  const trainRows = shuffled.slice(validCount);
  return {
    format,
    rows: rows.length,
    train: trainRows.length,
    valid: validRows.length,
    skipped,
    trainRows,
    validRows,
  };
}

/**
 * Write `train.jsonl` (and `valid.jsonl` when there is enough data) into a
 * data folder for `mlx_lm.lora --data`.
 */
export function writeMlxData(
  dataDir: string,
  split: DatasetSplit,
): { trainPath: string; validPath: string | null } {
  mkdirSync(dataDir, { recursive: true });
  const trainPath = join(dataDir, "train.jsonl");
  const toJsonl = (rows: readonly MlxRow[]): string =>
    rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
  writeFileSync(trainPath, toJsonl(split.trainRows), "utf8");
  if (split.validRows.length === 0) return { trainPath, validPath: null };
  const validPath = join(dataDir, "valid.jsonl");
  writeFileSync(validPath, toJsonl(split.validRows), "utf8");
  return { trainPath, validPath };
}
