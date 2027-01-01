# Optional MLX Fine-Tuning — From `kia learn export` to Updated Weights

Date: 2027-01-01

## Objective

Give Kia an **optional** path that turns the JSONL written by
`kia learn export` into real weight updates on Apple Silicon using MLX
(Apple's machine-learning framework), and installs the fine-tuned model back
into Kia's built-in engine so chat can use it.

This is off by default, manual, and requires explicit consent (`--yes`). Normal
`kia learn` behavior does not change: the automatic loop still grows
knowledge only, never weights.

## Honest scope

- Works only on **macOS on Apple Silicon** (`darwin` + `arm64`). Other
  platforms get a clear `unsupported_platform` error.
- The trainer lives in a **private Python environment** at
  `~/.kia/trainer/venv` and is installed by `kia train setup --yes`
  (uses `uv` when present, else `python3 -m venv`). It installs
  `mlx-lm[train]`.
- `kia train setup --yes` also clones `llama.cpp` (tag `b13885`, shallow) into
  `~/.kia/trainer/llama.cpp` and installs its converter requirements (includes
  PyTorch — a large download). Use `--no-gguf` to skip that part and export
  only the fused Hugging Face model folder (MLX can run that folder).
- The base model (`mlx-community/Qwen2.5-3B-Instruct-4bit` by default, about
  1.8 GB) is downloaded from Hugging Face by `mlx-lm` on the first
  `kia train start`, after confirmation. Nothing is downloaded without
  `--yes` or an interactive yes.
- `kia train start` trains a **LoRA adapter** (not full fine-tuning), which is
  the practical option for a 16 GB Mac.
- **Not included:** automatic training on a timer, desktop UI buttons, and
  training on non-Qwen bases for GGUF export (the built-in `mlx_lm` GGUF export
  supports only llama/mistral/mixtral; Kia uses the `llama.cpp` converter, which
  handles Qwen2.5).
- A fine-tune on a small export improves style/recall but does not replace
  retrieval; test the result before trusting it.

## Package `@kia/training`

- `dataset.ts`
  - `parseExportJsonl`: reads `kia learn export` output (`text`, `messages`,
    or `prompt`/`completion` rows; blank/invalid rows are counted and skipped,
    bad JSON reports its line number).
  - `convertExport`: converts rows to MLX format:
    - `chat` (default): every row becomes a `messages` array (user + assistant);
      knowledge chunks become a "remember and repeat this reference" pair.
    - `text`: every row becomes a plain `text` continuation row.
    - Deterministic shuffle (seeded) and a 10% validation split (minimum 1
      valid row when there are at least 4 rows; tiny datasets keep all rows in
      train).
  - `writeMlxData`: writes `train.jsonl` and (when present) `valid.jsonl`.
- `trainer.ts` — `Trainer` with injectable `spawn`, `pythonPath`, `uvPath`,
  `gitPath`, `platform` for tests:
  - `status()`: platform support, venv, `uv`/`python3`, `mlx-lm` version,
    GGUF converter readiness, runs folder.
  - `setup({ confirmed, withGguf, onOutput })`: creates the venv, installs
    `mlx-lm[train]`, optionally clones `llama.cpp` and installs converter
    requirements. Refuses without `confirmed: true`.
  - `prepare(file, { format, name })`: converts an export file into a run under
    `~/.kia/training/<run-id>/data/` with a `run.json` record.
  - `start({ exportFile | runId, base, iters, batchSize, numLayers, format, name, maskPrompt, resume, onOutput })`:
    prepares a run if given an export file, then runs
    `mlx_lm.lora --train` with the chosen base (aliases such as
    `qwen2.5-3b-instruct` map to `mlx-community/Qwen2.5-3B-Instruct-4bit`).
    Logs go to `~/.kia/training/<run-id>/train.log` and stream to output.
    Saves `adapters/adapters.safetensors` and marks the run `trained`.
  - `fuse(runId, { gguf, precision, install, onOutput })`:
    `mlx_lm.fuse --dequantize` merges the adapter into a fused model folder;
    then the `llama.cpp` converter makes an f16 GGUF, and `llama-quantize`
    (from Kia's engine runtime, `~/.kia/engine/llama-b13885/llama-quantize`)
    makes `f16` / `q8_0` / `q4_k_m` (default). `install: true` copies the GGUF
    to `~/.kia/models/<base-name>-ft-<runId>.gguf` and marks the run
    `installed`.
  - `list()` / `getRun(id)`: run records.
- `errors.ts`: `TrainerError` with codes (`unsupported_platform`,
  `consent_required`, `not_installed`, `missing_dataset`, `invalid_dataset`,
  `missing_converter`, `missing_quantize`, `command_failed`, ...).

## Engine: custom local models

`@kia/engine` now lists any `.gguf` file in `~/.kia/models` that is not in the
built-in catalog as a custom local model (`id` = file name without `.gguf`,
native provider, tools enabled, no embeddings). `findInstalled` and
`removeModel` accept custom ids, so a fine-tuned GGUF appears in `kia models`,
can be selected with `kia chat --model <id>`, and can be removed the same way
as catalog models.

## CLI

| Command                                                                                                                                    | Purpose                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `kia train status`                                                                                                                         | Show platform, venv, `mlx-lm` version, GGUF tools, runs folder          |
| `kia train setup [--yes] [--no-gguf]`                                                                                                      | Install MLX + `mlx-lm[train]` in `~/.kia/trainer/venv` (and GGUF tools) |
| `kia train prepare <file.jsonl> [--format chat\|text] [--name <name>]`                                                                     | Convert `kia learn export` output into MLX dataset files                |
| `kia train start <file.jsonl\|run-id> [--yes] [--base <hf-repo>] [--iters n] [--batch-size n] [--num-layers n] [--mask-prompt] [--resume]` | Train a LoRA adapter with MLX (may download the base model)             |
| `kia train list`                                                                                                                           | List fine-tune runs and their status                                    |
| `kia train fuse <run-id> [--no-gguf] [--precision f16\|q4_k_m\|q8_0] [--install]`                                                          | Merge adapter, export GGUF, optionally install into Kia models          |

### Example

```bash
kia learn export data.jsonl
kia train setup --yes                 # one time; large download (mlx-lm, torch, llama.cpp)
kia train prepare data.jsonl --name my-docs --format chat
kia train start my-docs --yes --iters 300 --mask-prompt
kia train fuse my-docs --precision q4_k_m --install
kia chat --model qwen2.5-3b-instruct-ft-my-docs
```

## Verification

- Unit tests (`packages/training/test/training.test.ts`): dataset parse,
  conversion, split, empty/broken input, deterministic output; `Trainer`
  with a fake spawn: consent and platform checks, setup command sequence,
  prepare, start (command line, log file, adapter output), fuse (mlx fuse,
  converter, quantize, install path, missing tools error).
- Engine test (`packages/engine/test/custom.test.ts`): custom GGUF listed,
  resolved, and removable.
- CLI argument tests (`apps/cli/test/args.test.ts`): new flags and help text.
- Real smoke (no MLX training): `kia train status`, `kia learn export`,
  `kia train prepare`, `kia train list`, and the clear "not installed" error
  from `kia train start` before setup.
- Real MLX training and GGUF export were not run in this workspace unless
  noted in the final report; run `kia train setup --yes` and the example above
  on the target Mac to verify with real weights.
