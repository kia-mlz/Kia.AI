import { looksLikeSecret } from "@kia/memory";
import { hashText } from "@kia/storage";

export interface TextChunk {
  content: string;
  contentHash: string;
}

/** Normalize whitespace and remove control characters that are not line breaks. */
export function normalizeText(text: string): string {
  let cleaned = "";
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 13) cleaned += "\n";
    else if (code < 32 && code !== 10 && code !== 9) cleaned += " ";
    else cleaned += char;
  }
  return cleaned
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Split text into overlapping chunks of at most `maxChars` characters. Chunk
 * boundaries prefer blank lines, then line breaks, then spaces.
 */
export function chunkText(
  text: string,
  options: { maxChars?: number; overlap?: number } = {},
): TextChunk[] {
  const normalized = normalizeText(text);
  if (normalized.length === 0) return [];
  const maxChars = Math.max(200, options.maxChars ?? 1200);
  const overlap = Math.max(0, Math.min(options.overlap ?? 150, maxChars - 100));
  const chunks: TextChunk[] = [];
  let start = 0;
  let seq = 0;
  while (start < normalized.length) {
    let end = Math.min(normalized.length, start + maxChars);
    if (end < normalized.length) {
      const window = normalized.slice(start, end);
      const boundary = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"));
      if (boundary > maxChars * 0.5) end = start + boundary;
    }
    const content = normalized.slice(start, end).trim();
    if (content.length >= 20 && !looksLikeSecret(content)) {
      chunks.push({ content, contentHash: hashText(content) });
      seq++;
    }
    if (end >= normalized.length) break;
    const nextStart = Math.max(start + 1, end - overlap);
    // Avoid an infinite loop if text is oddly shaped.
    if (nextStart <= start) break;
    start = nextStart;
    if (seq > 2000) break;
  }
  return chunks;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Turn an HTML page into readable plain text. Scripts and styles are dropped. */
export function htmlToText(html: string): string {
  return normalizeText(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|section|article|h[1-6]|li|tr|pre|blockquote)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, code: string) => {
        const lower = code.toLowerCase();
        if (lower.startsWith("#x")) {
          const value = Number.parseInt(lower.slice(2), 16);
          return Number.isFinite(value) && value > 0 ? String.fromCodePoint(value) : entity;
        }
        if (lower.startsWith("#")) {
          const value = Number.parseInt(lower.slice(1), 10);
          return Number.isFinite(value) && value > 0 ? String.fromCodePoint(value) : entity;
        }
        return ENTITIES[lower] ?? entity;
      }),
  );
}

/** True when a buffer looks like text (no NUL bytes in its start). */
export function looksLikeText(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 8000);
  for (let i = 0; i < limit; i++) if (bytes[i] === 0) return false;
  return true;
}
