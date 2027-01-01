# Model Load, Unload, and Memory Use

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objectives

Control which installed models sit in memory, and show the real memory use
after loading, instead of only the planning estimate from the fit report.

## Implemented (`@kia/models`)

### `ModelManager`

- `loaded({ signal? })`: reads `GET /api/ps` and returns `LoadedModel[]` with
  `model`, `sizeBytes` (memory the server reports), `sizeVramBytes` (part in
  GPU or unified memory), and `expiresAt`. Missing or odd fields are skipped;
  a bad answer or an unreachable server becomes a `ManagerError`
  (`provider_error`).
- `load(modelId, { keepAlive?, signal? })`:
  - Validates the model name and the keep-alive value (`5m`, `1h`, `-1`, or a
    number; default `5m`) before any network call.
  - Sends `POST /api/generate` with `{ model, prompt: "", keep_alive, stream:
    false }`. This only loads an installed model; it never downloads.
  - Reads `/api/ps` afterwards and returns the measured `LoadedModel`. If the
    server accepted the request but does not list the model as loaded, it
    returns `provider_error`. A 404 is `model_not_found`.
- `unload(modelId, { signal? })`: sends `POST /api/generate` with
  `keep_alive: 0`. The model files stay on disk. A bad name is `invalid_name`.

The fit report from the Model Manager was and stays an estimate. `loaded`
reports what the server measured.

### CLI

- `kia models loaded`: table of models in memory (model, memory, VRAM, expiry)
  and a total: `Loaded: 1 model(s), 4.1 GB of 16.0 GB memory (26%)`, plus the
  GPU/unified part when reported.
- `kia models load <name> [--keep-alive 5m]`: loads the model and prints the
  measured memory and the expiry time.
- `kia models unload <name>`: removes the model from memory and says that the
  files are still on disk.
- `kia models` and `kia models list` are unchanged.
- New option `--keep-alive <value>`; help text updated.

## Tests

- `bun test packages/models`: 22 tests (6 new: `/api/ps` parsing and URL,
  wrong answer and dead server, bad name and bad keep-alive make no request,
  load body with default and custom keep-alive plus measured memory,
  404 and "not listed after load", unload body with `keep_alive: 0`).
- `bun test apps/cli`: 13 tests (1 new: `models load --keep-alive` parsing and
  the missing-value error).
- Full suite: 194 passed, 0 failed in 12 files.
- Manual CLI runs on macOS in a temp `KIA_HOME`: `models loaded`, `models load
  llama3.2:3b`, and `models unload llama3.2:3b` printed the "Could not reach
  the local model server. ... Start Ollama and try again." error, exit 1.
  `models load llama3.2:3b --keep-alive forever` was refused before any
  request. `models load` without a name printed usage, exit 2.
- Not tested: a real load, unload, or memory measurement with Ollama. Ollama
  is not installed on this machine. The HTTP path is covered by tests with a
  fetch stub.

## Known limitations

- Memory numbers come from Ollama's `/api/ps`; on macOS unified memory the
  split between memory and VRAM follows what the server reports.
- Loading does not check the fit report again. The user chooses the model.
- No automatic unload before a chat. Models stay loaded until the keep-alive
  time ends or the user unloads them.
