# Inference and Model Serving

Status: client contract implemented (`CloudProvider`); serving stack and model
registry are design only. No model was downloaded and no GPU was reserved.

## Layers

1. **Foundation model** — a reputable, license-compatible pretrained model.
   Candidates: Qwen2.5 / Qwen3 family (Apache-2.0) for Persian, English, and
   tool use. Confirm the exact revision, license, and checksums on download.
2. **Inference engine** — vLLM (first candidate) or SGLang (alternate), on a
   private GPU worker behind the inference gateway. Chosen only after a
   benchmark; see "Acceptance" below. Ollama is not used.
3. **Model artifacts** — base weights, tokenizer, chat template, quantized
   variants, adapters, checkpoints live in an access-controlled object store or
   model registry with checksums and immutable versions. Never in Git.
4. **Agent runtime** — Kia.AI's own orchestration (`@kia/agent-runtime`):
   planning, structured tool proposals, validation, permissions, retries,
   cancellation, audit.
5. **Knowledge and memory** — retrieval index, memory, citations. These change
   context, not weights.
6. **Model improvement** — evaluation, prompt/workflow tuning, retrieval
   tuning, and approved LoRA/QLoRA jobs on remote GPUs.
7. **Foundation pretraining** — a separate, explicitly budgeted research
   program. Not started; a single T4-class runner is not enough for it.

## Runtime flow through the gateway

```mermaid
flowchart LR
  C[CloudProvider\nclient] -->|HTTPS/SSE| GW[API gateway\n/auth, /v1/chat/stream]
  GW --> IG[Inference gateway\nmodel routing, quotas]
  IG --> W1[GPU worker\napproved deployment]
  IG -. rollback .-> W0[previous stable deployment]
```

The gateway normalizes: streaming deltas, tool-call proposals, cancellation,
token usage, request IDs, and errors. It enforces per-user quota before the
request reaches a GPU.

## Client adapter (`CloudProvider`)

- Endpoints: `/v1/health`, `/v1/models`, `/v1/chat/stream`, `/v1/embeddings`.
- Cancellation: caller `AbortSignal` + per-request timeout (default 120 s).
- Errors: `ProviderError` with stable codes — `unauthorized`,
  `quota_exceeded`, `rate_limited`, `model_not_found`, `invalid_request`,
  `timeout`, `cancelled`, `provider_unavailable`, `bad_response`.
- Embeddings: batch input, count and dimension validation, no local download.
- Tested with fetch stubs in `packages/providers/test/cloud.test.ts`.

## Model registry fields (to implement)

Model ID, publisher, source URL + immutable revision, architecture, tokenizer,
chat template, context limit, parameter count, quantization, file list with
sizes and checksums, object location, license and redistribution status,
required engine version, GPU memory estimate, Persian/English and tool-call
evaluation results, state (`candidate → downloaded → evaluated → approved →
staging → production → deprecated → revoked`), evaluation report, approver,
deployment time.

## Lifecycle

```mermaid
flowchart LR
  C[candidate] --> D[downloaded\nquarantine]
  D --> E[evaluated\nPersian/English/tools/safety]
  E --> A[approved]
  A --> S[staging]
  S --> P[production\ncanary + approval]
  P --> X[deprecated]
  X --> R[revoked]
  P -. rollback .-> Prev[previous stable]
```

No new or fine-tuned model goes to production without evaluation and an
explicit approval policy.

## Embeddings and reranking

Embedding model, version, and dimension are stored with every vector so a model
change can trigger re-indexing. Lexical retrieval stays available when the
embedding service is down. Reranking is added only if evaluation proves a
measurable gain.

## Acceptance test before choosing an engine

Same prompt set, same GPU, same model revision: time to first token, tokens/s
under concurrency, tool-call JSON validity, cancellation, restart behavior,
Persian output quality, memory use. Record results in an evaluation report.
