import { type EmbeddingProvider, ProviderError } from "@kia/providers";
import { err, ok, type Result } from "@kia/shared";
import type {
  MemoryCategory,
  MemoryEmbeddingStore,
  MemoryRecord,
  MemoryStore,
  SettingsStore,
} from "@kia/storage";

/** Default local embedding model. It is optional: nothing is downloaded here. */
export const DEFAULT_EMBEDDING_MODEL = "nomic-embed-text";

/** Settings key for the chosen embedding model. */
export const MEMORY_EMBEDDING_MODEL_KEY = "memory.embeddingModel";

export interface SemanticSearchOptions {
  /** Embedding model name. Vectors from another model are ignored. */
  model?: string;
  category?: MemoryCategory;
  projectId?: string | null;
  limit?: number;
  /** Hits below this cosine similarity are dropped. Defaults to 0. */
  minScore?: number;
  signal?: AbortSignal;
}

export interface SemanticHit {
  memory: MemoryRecord;
  /** Cosine similarity between the query and the memory, from -1 to 1. */
  score: number;
}

export interface IndexMemoriesOptions {
  model?: string;
  category?: MemoryCategory;
  projectId?: string | null;
  /** Texts sent to the model in one request. Defaults to 16. */
  batchSize?: number;
  signal?: AbortSignal;
}

export interface IndexMemoriesResult {
  /** Memories that got a new vector in this run. */
  embedded: number;
  /** Memories that already had a vector from the same model. */
  skipped: number;
}

export function getEmbeddingModel(
  settings: SettingsStore,
  fallback: string = DEFAULT_EMBEDDING_MODEL,
): string {
  const value = settings.get(MEMORY_EMBEDDING_MODEL_KEY)?.trim();
  return value && value.length > 0 ? value : fallback;
}

export function setEmbeddingModel(settings: SettingsStore, model: string): void {
  const name = model.trim();
  if (name.length === 0) throw new Error("Embedding model name must not be empty.");
  settings.set(MEMORY_EMBEDDING_MODEL_KEY, name);
}

/** Cosine similarity. Returns 0 for different sizes or zero vectors. */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Make sure the selected memories have a vector from `model`. Missing vectors
 * and vectors from another model are rebuilt in batches. On a provider error,
 * nothing from the failing batch is saved and the error is returned.
 */
export async function indexMemories(
  embedder: EmbeddingProvider,
  embeddings: MemoryEmbeddingStore,
  memories: MemoryStore,
  options: IndexMemoriesOptions = {},
): Promise<Result<IndexMemoriesResult, ProviderError>> {
  const model = options.model?.trim() || DEFAULT_EMBEDDING_MODEL;
  const batchSize = Math.max(1, options.batchSize ?? 16);
  const all = memories.list({
    ...(options.category !== undefined ? { category: options.category } : {}),
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
    limit: 200,
  });
  const pending: MemoryRecord[] = [];
  let skipped = 0;
  for (const memory of all) {
    const existing = embeddings.get(memory.id);
    if (existing && existing.model === model && existing.vector.length > 0) skipped++;
    else pending.push(memory);
  }
  let embedded = 0;
  for (let start = 0; start < pending.length; start += batchSize) {
    const batch = pending.slice(start, start + batchSize);
    const result = await embedder.embed({
      model,
      input: batch.map((memory) => memory.content),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (!result.ok) return err(result.error);
    for (const [index, memory] of batch.entries()) {
      const vector = result.value[index];
      if (!vector || vector.length === 0) {
        return err(
          new ProviderError({
            code: "bad_response",
            message: "The embedding provider returned too few vectors.",
          }),
        );
      }
      embeddings.set(memory.id, model, vector);
      embedded++;
    }
  }
  return ok({ embedded, skipped });
}

/**
 * Search stored memories by meaning. Only memories that already have a vector
 * from the chosen model are compared; run `indexMemories` first. Keyword
 * search stays in `MemoryStore.search` and is not changed by this.
 */
export async function semanticSearch(
  embedder: EmbeddingProvider,
  embeddings: MemoryEmbeddingStore,
  memories: MemoryStore,
  query: string,
  options: SemanticSearchOptions = {},
): Promise<Result<SemanticHit[], ProviderError>> {
  const text = query.trim();
  if (text.length === 0) return ok([]);
  const model = options.model?.trim() || DEFAULT_EMBEDDING_MODEL;
  const limit = Math.max(1, Math.min(options.limit ?? 10, 100));
  const minScore = options.minScore ?? 0;
  const result = await embedder.embed({
    model,
    input: [text],
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!result.ok) return err(result.error);
  const queryVector = result.value[0];
  if (!queryVector || queryVector.length === 0) {
    return err(
      new ProviderError({
        code: "bad_response",
        message: "The embedding provider returned no vector for the query.",
      }),
    );
  }
  const candidates = memories.list({
    ...(options.category !== undefined ? { category: options.category } : {}),
    ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
    limit: 200,
  });
  const hits: SemanticHit[] = [];
  for (const memory of candidates) {
    const stored = embeddings.get(memory.id);
    if (!stored || stored.model !== model) continue;
    if (stored.vector.length !== queryVector.length) continue;
    const score = cosineSimilarity(queryVector, stored.vector);
    if (score >= minScore) hits.push({ memory, score });
  }
  hits.sort(
    (a, b) =>
      b.score - a.score ||
      b.memory.relevance - a.memory.relevance ||
      b.memory.updatedAt.localeCompare(a.memory.updatedAt),
  );
  return ok(hits.slice(0, limit));
}
