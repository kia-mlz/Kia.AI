import type { ModelInfo } from "@kia/providers";

/** Pinned llama.cpp release used by the bundled runtime. */
export const LLAMA_RELEASE = "b13885";

/** Release asset for macOS on Apple Silicon. Other platforms are not supported by auto-install. */
export const RUNTIME_ASSET = `llama-${LLAMA_RELEASE}-bin-macos-arm64.tar.gz`;
export const RUNTIME_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}/${RUNTIME_ASSET}`;
export const RUNTIME_SIZE_BYTES = 17_999_858;

export interface EngineModelSpec {
  /** Short id used in commands, settings, and sessions. */
  id: string;
  /** GGUF file name inside the models folder. */
  fileName: string;
  url: string;
  sizeBytes: number;
  family: string;
  parameterSize: string;
  quantization: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsEmbedding: boolean;
}

/** Curated, openly licensed GGUF models. Nothing is downloaded without consent. */
export const ENGINE_MODELS: readonly EngineModelSpec[] = [
  {
    id: "qwen2.5-3b-instruct",
    fileName: "qwen2.5-3b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf",
    sizeBytes: 2_104_932_768,
    family: "qwen2.5",
    parameterSize: "3B",
    quantization: "Q4_K_M",
    contextWindow: 32768,
    supportsTools: true,
    supportsEmbedding: false,
  },
  {
    id: "qwen2.5-1.5b-instruct",
    fileName: "qwen2.5-1.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf",
    sizeBytes: 1_117_320_736,
    family: "qwen2.5",
    parameterSize: "1.5B",
    quantization: "Q4_K_M",
    contextWindow: 32768,
    supportsTools: true,
    supportsEmbedding: false,
  },
  {
    id: "qwen2.5-0.5b-instruct",
    fileName: "qwen2.5-0.5b-instruct-q4_k_m.gguf",
    url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf",
    sizeBytes: 491_400_032,
    family: "qwen2.5",
    parameterSize: "0.5B",
    quantization: "Q4_K_M",
    contextWindow: 32768,
    supportsTools: true,
    supportsEmbedding: false,
  },
  {
    id: "nomic-embed-text-v1.5",
    fileName: "nomic-embed-text-v1.5.Q4_K_M.gguf",
    url: "https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q4_K_M.gguf",
    sizeBytes: 84_106_624,
    family: "nomic-bert",
    parameterSize: "137M",
    quantization: "Q4_K_M",
    contextWindow: 8192,
    supportsTools: false,
    supportsEmbedding: true,
  },
];

export const DEFAULT_ENGINE_MODEL = "qwen2.5-3b-instruct";

/** Alias names accepted for an embedding model (for older settings). */
export const EMBEDDING_ALIASES: Record<string, string> = {
  "nomic-embed-text": "nomic-embed-text-v1.5",
  "nomic-embed-text:v1.5": "nomic-embed-text-v1.5",
};

export function findModelSpec(id: string): EngineModelSpec | undefined {
  return ENGINE_MODELS.find((item) => item.id === id || item.fileName === id);
}

export function modelInfoFor(spec: EngineModelSpec): ModelInfo {
  return {
    id: spec.id,
    provider: "native",
    family: spec.family,
    parameterSize: spec.parameterSize,
    quantization: spec.quantization,
    contextWindow: spec.contextWindow,
    sizeBytes: spec.sizeBytes,
    supportsTools: spec.supportsTools,
    supportsVision: false,
    supportsEmbedding: spec.supportsEmbedding,
    supportsStreaming: true,
  };
}
