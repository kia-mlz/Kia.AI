# Model Manager

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## Objectives

Hardware-aware model management: report which local models fit the machine,
download a model only after explicit user consent and a compatibility check,
and remove a model only after confirmation.

## Implemented (`@kia/models`)

- `detectHardware()`: platform, architecture, CPU model and count, total and
  free memory from the OS, and free disk space at the Kia data folder.
- Resource profiles: `low`, `balanced`, `high`. Each keeps a reserve for the
  OS and allows one model to use a share of the rest.
- `fitModel()`: estimates weights (file size or parameter count), 15% runtime
  overhead, and a 4096-token KV cache. Status: `good` (under 90% of budget),
  `tight` (up to the budget), `no` (over the budget). This is a planning
  estimate, not a measurement.
- `ModelManager`:
  - `report()`: installed models from the provider, each with a fit report
    against real memory.
  - `pull(id, { confirmed, profile, onProgress, signal })`: requires
    `confirmed: true`. Refuses a bad name, a model that does not fit the
    profile (`incompatible`), or a size larger than free disk
    (`insufficient_disk`). Streams progress from `/api/pull`.
  - `remove(id, { confirmed })`: requires `confirmed: true`. Calls
    `/api/delete`.
  - Never downloads anything automatically. No paid service.

## CLI

- `kia models` — machine summary and a table of models with size, context,
  fit status, and reason.
- `kia models pull <name> [--profile low|balanced|high] [--yes]` — asks before
  download; without a terminal it prints how to confirm with `--yes`.
- `kia models remove <name> [--yes]` — asks before removal.

## Tests

- `bun test packages/models`: 16 tests passed (budget math, parameter parsing,
  estimate growth, 7-8B fits on 16 GB balanced, 32B refused, tight near the
  budget, tiny machine refused, provider failure, consent required, bad names,
  progress stream and request body, incompatible refusal, disk refusal, error
  line and dead server, delete request, 404 mapping).
- CLI: `kia models` and `kia models pull` without `--yes` were run manually.
  With no Ollama server the CLI prints the provider error and recovery hint.
- Not tested: a real download or removal against an Ollama server. Ollama is
  not installed in this environment. Request bodies and streams are covered by
  stub-fetch tests.

## Known limitations

- The memory estimate is a heuristic. It does not measure real usage after
  load.
- No model load/unload or keep-alive control yet.
- Removal does not check whether the model is in use.
