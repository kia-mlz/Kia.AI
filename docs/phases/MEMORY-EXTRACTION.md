# Memory Extraction from Conversations

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Objectives

Turn useful statements from conversations into saved memories. The user stays
in control: they choose the mode, see candidates before they are saved, and can
list, search, add, and delete memories. No model is needed for extraction.

## Implemented (`@kia/memory`)

### Extraction (`extractMemories`)

- Rule-based and deterministic. Reads only `user` messages; the assistant and
  tool output are never read.
- Splits text into sentences (`.`, `!`, `?`, `؟`, `۔`, new lines). Questions,
  short text (under 6 characters), and very long text (over 240 characters)
  are skipped.
- Rules match English and Persian on text with the Persian zero-width
  non-joiner removed, so `می‌کنم` and `میکنم` both match:
  - identity (`my name is`, `call me`, `اسم من`, `اسمم`, `من را ... صدا کن`) →
    category `user`, confidence 0.8.
  - preference (`I prefer/like/love/use/...`, `من ترجیح می‌دهم/دوست دارم/...`) →
    category `user`, confidence 0.7.
  - habits (`I always/never/usually`, `من همیشه/هرگز/معمولاً`) → `user`, 0.6.
  - profile words (`my timezone/email/editor/os/...`) → `user`, 0.7.
  - explicit remember (`remember`, `یادت باشه`, `به یاد داشته باش`) →
    category `knowledge`, 0.9.
- Every candidate has the matched rule id, confidence, and a source
  (`conversation:<session id>`).
- Secret filter (`looksLikeSecret`): text that looks like a password, API key,
  token, private key (`password:`, `sk-...`, `ghp_...`, `AKIA...`, `xox...`,
  `-----BEGIN ... PRIVATE KEY-----`, `رمز:`, `توکن:`) is never offered or
  saved.
- Duplicates inside one message are removed.

### Saving and deduplication

- `pendingCandidates(store, messages, options)` removes candidates that are
  already stored (same category, project, and normalized text) using the new
  `MemoryStore.has()`.
- `saveMemories(store, candidates, options)` stores approved candidates with
  confidence, relevance, and source, and reports saved, duplicate, and
  rejected (secret) candidates.
- Project isolation is kept: memories can be saved with `projectId`; the
  duplicate check respects it.

### User control (`memory.extraction` setting)

- Modes: `off`, `ask`, `auto`. Default is `ask`.
- `getExtractionMode()` and `setExtractionMode()` read and write the setting
  `memory.extraction` in SQLite. An unknown stored value falls back to `ask`.
- Interactive `kia chat` after each answer:
  - `off`: nothing happens.
  - `ask`: shows each candidate and asks `Save this memory? [y/N]`.
  - `auto`: saves new candidates and prints `Memory saved [...]`.
- `kia ask` (one shot, non-interactive) saves only in `auto` mode.
- No candidates are saved without the user's choice in `ask` mode. Piped input
  (no terminal) never saves in `ask` mode.

### CLI (`kia memory`)

| Command                                     | Purpose                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------- |
| `kia memory` or `kia memory list`           | List saved memories (`--category` filters)                                 |
| `kia memory search <text>`                  | Keyword search (`--category` filters)                                      |
| `kia memory add <text>`                     | Add a memory by hand (`--category`, default `user`)                        |
| `kia memory delete <id>`                    | Delete one memory                                                          |
| `kia memory mode [off\|ask\|auto]`          | Show or set automatic extraction                                           |
| `kia memory extract [--session id] [--yes]` | Find candidates in a saved session (default: latest) and ask before saving |

- `kia memory add` refuses text that looks like a secret.
- `kia memory extract` shows candidates and asks `Save N memory candidate(s)? [y/N]`.
  Without a terminal it needs `--yes`. Already saved ones are skipped.
- `--category` accepts `working`, `conversation`, `user`, `project`,
  `knowledge`, `execution`, `skill`; any other value is an error.

## Tests

- `bun test packages/memory`: 12 tests passed: English identity and
  preference extraction, assistant messages ignored, Persian with and without
  ZWNJ, remember rule → knowledge, questions/short/long text ignored, secret
  filter in extraction, duplicate candidates in one message, `looksLikeSecret`
  shapes and ordinary text, `pendingCandidates` deduplication, `saveMemories`
  saved/duplicate/rejected, source history, `MemoryStore.has` with category
  and project, mode default/set/invalid value.
- `bun test apps/cli`: 12 tests passed (one new test for the `memory` command
  and `--category` validation).
- Manual CLI runs on macOS in a temp `KIA_HOME`: `memory mode` (default `ask`,
  set `auto`), `memory add` (saved, duplicate, secret refused with exit 1),
  bad `--category` (exit 1 with help), `memory list`, `memory search`,
  `memory extract` with no sessions, without `--yes` (exit 2, nothing saved),
  with `--yes` (2 candidates saved), again (no new candidates), `memory
  delete` (deleted, missing id exit 1).
- Not tested: the interactive `kia chat` prompt with a real model, because
  Ollama is not installed on this machine. The prompt code path uses the same
  `pendingCandidates` / `saveMemories` functions covered by tests.

## Known limitations

- Extraction is rule based, not model based. Statements that do not match a
  rule are not suggested. A future model-assisted extractor can reuse
  `saveMemories` and the same consent flow.
- Only user messages are read. Facts the assistant found are not extracted.
- The secret filter is a pattern check. It is a safety net, not a guarantee.
- Semantic recall (embeddings) is still not implemented; recall stays keyword
  based.
