# Phase 9 — Multimodal Interfaces and Media Queue

Date: 2027-01-01

## Objectives

Add interfaces for image understanding, image generation, image edit, audio
transcription, and video generation. Each modality must work alone and give a
clear error when its backend cannot do it. Media jobs run in a persistent
queue and never block chat.

## Implemented

### `@kia/media`

- `MediaBackend` interface: `id`, `capabilities()`, `healthCheck()`,
  `generateImage()`, `editImage()`, `understandImage()`, `transcribeAudio()`,
  `generateVideo()`. Every method returns a `Result` with `MediaError`.
- `MediaCapabilities`: booleans for `imageGeneration`, `imageEdit`,
  `imageUnderstanding`, `audioTranscription`, `videoGeneration`. Capabilities
  come from the backend, not its name.
- `MediaError` codes: `unsupported`, `backend_unavailable`, `invalid_input`,
  `not_found`, `cancelled`, `failed`. Each error has a clear message and a
  recovery hint.
- `UnavailableMediaBackend` (id `none`): the default. All capabilities are
  false and every action fails with `unsupported` and a message such as
  "Image generation is not available. No media backend is configured."
- `FakeMediaBackend` (id `fake`): deterministic test backend. Images, edits,
  and videos are SVG files visibly marked `FAKE` and "Not a real result".
  Understanding and transcription return text marked `[fake ...]` that says it
  does not come from a real model. Video is off by default. Missing input
  files, empty prompts, aborted jobs, and turned-off capabilities produce the
  matching error code.
- `MediaQueue`: takes jobs from `MediaJobStore`, runs the oldest queued job
  one at a time, and saves the result or the error. `runAll` repeats until the
  queue is empty or the signal is aborted. `cancel` stops queued jobs;
  `requeueRunning` puts jobs left in `running` after a crash back in the
  queue. Every processed job writes one audit record (tool `media`, action
  `write` for generated files and `read` for understanding or transcription,
  outcome `ok` or `error`).
- Generated files go to `artifactsDir()` (`$KIA_HOME/artifacts`, see
  `@kia/shared`).

### `@kia/storage`

- Schema v3 adds the `media_jobs` table (kind, prompt, input path, status,
  backend, result path or text, error code and message, timestamps).
- `MediaJobStore`: `create`, `get`, `list({status, limit})`, `nextQueued`
  (oldest first), `markRunning`, `markDone`, `markFailed`, `cancel`,
  `requeueRunning`.

### CLI

| Command                                          | Purpose                                      |
| ------------------------------------------------ | -------------------------------------------- |
| `kia media [list]`                               | List recent media jobs with state and result |
| `kia media image <prompt> [--run]`               | Queue an image generation job                |
| `kia media edit <file> <instruction> [--run]`    | Queue an image edit job                      |
| `kia media understand <file> [question] [--run]` | Queue an image understanding job             |
| `kia media audio <file> [--run]`                 | Queue an audio transcription job             |
| `kia media video <prompt> [--run]`               | Queue a video generation job                 |
| `kia media run [--backend none\|fake]`           | Process queued jobs one at a time            |
| `kia media cancel <id>`                          | Cancel a queued job                          |

- `--backend` selects the backend for this run; default is the
  `media.backend` setting, else `none`. Unknown backend names exit with code 2.
- Input file paths are resolved from the workspace.
- `run` and `--run` exit 1 when a job fails. The error line gives the code and
  message, and a hint points to `--backend fake` or a real backend.
- A failed job stays in the history; it is not retried automatically.

## Security and honesty

- No paid service and no automatic model download.
- The default backend is `none`: nothing pretends to generate or understand
  media. Fake output is always marked FAKE and never looks like a real result.
- Jobs write into `$KIA_HOME/artifacts`; input files are only read.
- Every processed job is in the audit log and in the local database.
- Known limitation: there is no real local media backend adapter yet (for
  example a local image model server or a Whisper server). `MediaBackend` is
  the extension point for one. Video generation is expected to stay
  unsupported on 16 GB Apple Silicon (see `docs/PHASE-0-AUDIT.md`).

## Tests

- `bun test packages/media`: 9 tests:
  - `UnavailableMediaBackend`: all capabilities false, clear `unsupported`
    error with recovery hint for all five actions.
  - `FakeMediaBackend`: fake SVG image with FAKE marker and stable file name,
    prompt and input file validation, edit/understand/transcribe output,
    video off by default and on when enabled, `backend_unavailable`,
    `cancelled`.
  - `MediaQueue`: ordered run of three job kinds with stored results and three
    audit records (write/read actions), failed video job with `unsupported` and
    audit outcome `error`, cancel and recovery of running jobs, persistence
    across reopen, and schema upgrade `[1, 2, 3]`.
- `bun test apps/cli`: 15 tests (1 new for `media` and `--backend`).
- Full suite: 218 passed, 0 failed in 14 files.
- Manual CLI runs on macOS in a temp `KIA_HOME` and workspace:
  - `media image` queued a job; `media run` with the default backend failed
    it with "Image generation is not available. No media backend is
    configured." and exit 1.
  - `image`, `edit`, `understand`, and `audio` with `--run --backend fake`
    succeeded; image and edit wrote `fake-*.svg` files under
    `$KIA_HOME/artifacts`; understanding and transcription printed `[fake ...]`
    text.
  - Missing input file failed with `not_found`; `video --run --backend fake`
    failed with `unsupported`; cancel of a queued job worked and a missing id
    gave exit 1; unknown backend and bad subcommand gave usage and exit 2.
- Not tested: a real image, audio, or video model (no such backend is
  installed or configured here).

## Known limitations

- Only two backends exist: `none` and `fake`.
- Jobs run one at a time in the CLI; there is no background worker process.
- A failed job cannot be retried with a different backend from the CLI; queue
  it again.
- Understanding and transcription output is text only; it is not yet added to
  a chat session or memory.
