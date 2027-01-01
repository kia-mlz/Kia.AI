import type { MemoryCategory, MemoryRecord, MemoryStore } from "@kia/storage";

export interface ConversationMessage {
  role: string;
  content: string;
}

/** One memory suggested by the extractor. Nothing is saved until the caller asks. */
export interface MemoryCandidate {
  content: string;
  category: MemoryCategory;
  confidence: number;
  /** Rule that matched, for display and debugging. */
  rule: string;
  /** Where the text came from, for example `conversation:<session id>`. */
  source: string;
}

export interface ExtractOptions {
  /** Session id used in the source field. */
  sessionId?: string;
}

export interface SaveMemoriesOptions {
  projectId?: string | null;
}

export interface SaveMemoriesResult {
  saved: MemoryRecord[];
  /** Candidates that already existed in the same category and project. */
  duplicates: MemoryCandidate[];
  /** Candidates refused by the secret filter. */
  rejected: MemoryCandidate[];
}

interface Rule {
  id: string;
  category: MemoryCategory;
  confidence: number;
  pattern: RegExp;
}

/**
 * Deterministic rules. Matching is done on text with the Persian zero-width
 * non-joiner removed, so `می‌کنم` and `میکنم` both match. Questions are
 * ignored. Only `user` messages are read, never the assistant or tool output.
 */
const RULES: readonly Rule[] = [
  {
    id: "remember-en",
    category: "knowledge",
    confidence: 0.9,
    pattern: /\b(?:please\s+)?remember\b/i,
  },
  {
    id: "remember-fa",
    category: "knowledge",
    confidence: 0.9,
    pattern: /(?:یادت باشه|یادت باشد|به یاد داشته باش|یادداشت کن)/,
  },
  {
    id: "identity-en",
    category: "user",
    confidence: 0.8,
    pattern: /\b(?:my name is|call me)\b/i,
  },
  {
    id: "identity-fa",
    category: "user",
    confidence: 0.8,
    pattern: /(?:^|\s)(?:اسم من|اسمم)(?:\s|$)|من را \S+ صدا کن|منو \S+ صدا کن/,
  },
  {
    id: "preference-en",
    category: "user",
    confidence: 0.7,
    pattern: /\bI (?:prefer|like|love|use|work with|work as|live in|speak|study|am learning)\b/i,
  },
  {
    id: "preference-fa",
    category: "user",
    confidence: 0.7,
    pattern:
      /(?:^|\s)من (?:ترجیح میدهم|ترجیح میدم|دوست دارم|استفاده میکنم|کار میکنم|زندگی میکنم|زبانم|دانشجو|دانشآموز)/,
  },
  {
    id: "habit-en",
    category: "user",
    confidence: 0.6,
    pattern: /\bI (?:always|never|usually|often)\b/i,
  },
  {
    id: "habit-fa",
    category: "user",
    confidence: 0.6,
    pattern: /(?:^|\s)من (?:همیشه|هرگز|معمولاً|معمولا)/,
  },
  {
    id: "profile-en",
    category: "user",
    confidence: 0.7,
    pattern:
      /\bmy (?:time ?zone|email|editor|os|operating system|laptop|computer|language|goal|project)\b/i,
  },
];

const MIN_LENGTH = 6;
const MAX_LENGTH = 240;

/**
 * Find memory candidates in the user's messages. This function is pure: it
 * reads no storage and saves nothing. Works without a model.
 */
export function extractMemories(
  messages: readonly ConversationMessage[],
  options: ExtractOptions = {},
): MemoryCandidate[] {
  const source =
    options.sessionId && options.sessionId.length > 0
      ? `conversation:${options.sessionId}`
      : "conversation";
  const seen = new Set<string>();
  const out: MemoryCandidate[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    for (const raw of splitSentences(message.content)) {
      const content = raw.replace(/\s+/g, " ").trim();
      if (content.length < MIN_LENGTH || content.length > MAX_LENGTH) continue;
      if (/[?؟]\s*$/.test(content)) continue;
      if (looksLikeSecret(content)) continue;
      const compact = content.replace(/\u200c/g, "");
      const rule = RULES.find((item) => item.pattern.test(compact));
      if (!rule) continue;
      const key = `${rule.category}:${content.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        content,
        category: rule.category,
        confidence: rule.confidence,
        rule: rule.id,
        source,
      });
    }
  }
  return out;
}

/**
 * Candidates that are not stored yet. Duplicate check uses the same rule as
 * `MemoryStore.create`: same category, same project, same normalized text.
 */
export function pendingCandidates(
  store: MemoryStore,
  messages: readonly ConversationMessage[],
  options: ExtractOptions & SaveMemoriesOptions = {},
): MemoryCandidate[] {
  const projectId = options.projectId ?? null;
  return extractMemories(messages, options).filter(
    (candidate) => !store.has(candidate.category, candidate.content, projectId),
  );
}

/**
 * Save candidates. Secrets are refused here again as a safety net. Duplicates
 * are reported, not saved twice. The caller decides which candidates to pass
 * (that is where user consent lives).
 */
export function saveMemories(
  store: MemoryStore,
  candidates: readonly MemoryCandidate[],
  options: SaveMemoriesOptions = {},
): SaveMemoriesResult {
  const projectId = options.projectId ?? null;
  const result: SaveMemoriesResult = { saved: [], duplicates: [], rejected: [] };
  for (const candidate of candidates) {
    if (looksLikeSecret(candidate.content)) {
      result.rejected.push(candidate);
      continue;
    }
    const created = store.create({
      category: candidate.category,
      content: candidate.content,
      source: candidate.source,
      confidence: candidate.confidence,
      relevance: candidate.confidence,
      projectId,
    });
    if (created.duplicate) result.duplicates.push(candidate);
    else result.saved.push(created.memory);
  }
  return result;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:password|passwd|api[ _-]?key|secret|token|private[ _-]?key)\s*[:=]\s*\S+/i,
  /\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:رمز|گذرواژه|گذر واژه|توکن|کلید خصوصی)\s*[:=]\s*\S+/,
];

/**
 * True when the text looks like it holds a credential. Such text is never
 * offered as a memory. This is a pattern check, not a guarantee.
 */
export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?؟۔])\s+|\s*(?:\r?\n)+\s*/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}
