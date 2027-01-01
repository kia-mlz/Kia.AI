# Test Report

Updated: 2027-01-01 (V4 cloud-first change set; adds the gateway, accounts, and email verification/password reset)

## Automated checks (macOS arm64, Bun 1.5.0)

| Check               | Result                                          |
| ------------------- | ----------------------------------------------- |
| `bun install`       | ok, 77 packages                                 |
| `bun run typecheck` | pass                                            |
| `bun run lint`      | pass, 199 files                                 |
| `bun test`          | 280 pass, 0 fail, 1549 expect() calls, 25 files |
| `bun run build`     | pass, packages plus Vite desktop bundle built   |

Test counts changed from the previous record (250 pass, 19 files): the
`OllamaProvider` tests (11) and `ModelManager` tests (17) were removed with
those modules; `packages/providers/test/cloud.test.ts` adds 12 cloud adapter
tests; `packages/storage/test/auth.test.ts` adds 6 AuthStore tests and
`apps/cloud-api/test/auth.test.ts` adds 12 gateway account/session/email tests.
The email verification and password reset change set adds 2 AuthStore tests
and 4 gateway tests. The desktop cloud account change set adds 4 tests in
`apps/desktop/test/cloud-session.test.ts`, plus 2 gateway and 1 desktop test for
self-service API keys, and 5 page tests plus 1 desktop test for the email link
pages and the resend/forgot buttons (280 pass, 1549 expect() calls, 25 files).

## Email link page tests (`apps/cloud-api/test/pages.test.ts`)

Covered: the verify page is HTML with `no-store`, `DENY` framing, and a
`default-src 'none'` CSP and holds the token in a hidden form field; a missing
or `<script>` token gives an error page and the script text is never in the
HTML; the verify form confirms once (second submit 400); the reset form checks
the two passwords and the length without using the token, then sets the new
password and refuses reuse; pages give 503 without an account store and 405
for other methods. Real HTTP smoke of the links, forms, and the security
headers also passed.

## Desktop cloud account tests (`apps/desktop/test/cloud-session.test.ts`)

Against the real gateway code and `FakeProvider`: wrong password gives an
`unauthorized` error and no session; sign-in stores the account and the
provider lists models, chats, and reports health with the session token; an
expired access token is refreshed before the call; the device session list
marks the current device and revoking the other device ends its access;
sign-out clears the session and later calls fail with `unauthorized`. A real
HTTP smoke of the desktop API against the dev gateway also passed (login,
account, sessions, models, chat with the session token, logout). The desktop
account card (sessions and API key sections) was not viewed in a browser.

API key tests cover: a signed-in session creates a key (`kia_...`), the raw key
works on model endpoints, the list hides the raw key, an API key or platform
key gets 403 on key management, revoke ends the key (401 after), a second
revoke reports `revoked: false`, a bad label gives 400, a default label is
`API key`, wrong methods give 405; desktop session methods create, list, and
revoke keys against the real gateway code.

## Account and session tests

`packages/storage/test/auth.test.ts` covers: user creation with email and
password rules, duplicate email refusal, Argon2id hashing (raw password not in
the row), password verify, API keys returned once and stored hashed, key
revoke, session creation, access token auth, refresh rotation (old refresh and
old access token refused), logout revoke, expired access and refresh tokens,
session list per user, revoke by id.

`apps/cloud-api/test/auth.test.ts` covers: wrong password and unknown email
401, missing fields 400, login tokens on model endpoints and `/v1/auth/me`,
session list with `current`, refresh rotation, logout, revoke one device while
another keeps working, account API keys and revoke, platform key has no
sessions, 10 failed logins -> 429, login without an account store -> 503, and
a `CloudProvider` client with a session access token. Email tests cover:
verification link sent once to the right address, confirm marks
`emailVerified`, single use, invalid token 400, no second mail for a verified
account; unknown emails get `{ ok: true }` and no mail; 3 link requests per
email per 15 minutes then 429; reset weak password 400 without using the
token, wrong token 400, reset changes the password, ends old sessions and
refresh tokens, old password refused, new password signs in, token reuse 400;
email routes without an account store 503. Not tested: real email delivery.

## Gateway tests (`apps/cloud-api/test/gateway.test.ts`)

Covered against an in-memory database and `FakeProvider`:

- Health without a key; missing or wrong key gives 401 `unauthorized` with
  `x-kia-request-id`.
- `/v1/models` lists backend models with capabilities.
- `/v1/chat/stream` SSE: text deltas, `done`, `[DONE]`; tool-call event without
  execution; one usage event per stream.
- Invalid JSON, empty messages, bad tool shape -> 400; unknown model -> 404;
  embedding model on chat and chat model on embeddings -> 400; embedding batch
  over 64 texts -> 400.
- `/v1/embeddings` returns vectors and records usage.
- Monthly token quota -> 402 per tenant; other tenant not blocked.
- Rate limit per tenant -> 429; window reset; other tenant not limited.
- A `CloudProvider` client against the gateway: health, models, chat,
  embeddings, bad key (`unauthorized`), unknown model (`model_not_found`).
- A provider error in the stream becomes an SSE `error` event.
- `DevEchoProvider` answers carry the `[dev-echo]` marker and state that no
  model runs.

## Real HTTP smoke run: gateway dev server + CLI

`KIA_CLOUD_KEYS=devkey:dev KIA_CLOUD_PORT=18990 bun apps/cloud-api/src/main.ts`
with a temporary `KIA_HOME`, then the CLI with `KIA_CLOUD_API_URL` and
`KIA_CLOUD_API_KEY=devkey`:

| Command                               | Result                                                                                                                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| gateway start                         | `Backend: dev-echo (development echo, no model)`, schema 5, `cloud.sqlite`                                                                                                                                                                     |
| `kia doctor`                          | `[ok] Cloud API: cloud 0.1.0 at http://127.0.0.1:18990`, `[ok] Models: 2 available`, exit 0                                                                                                                                                    |
| `kia models`                          | `dev-echo-chat` (tools no, context 4096), `dev-echo-embed` (embedding yes)                                                                                                                                                                     |
| `kia ask "سلام" --model dev-echo-chat` | `[dev-echo] No model is running on this gateway. You said: سلام`, exit 0                                                                                                                                                                        |
| `kia ask` with a wrong key            | sign-in error from `CloudProvider`                                                                                                                                                                                                             |
| account run                           | `admin create-user` + `create-key` ok; login returned tokens (hidden); `/v1/auth/me` returned the user; CLI `doctor` and `ask` worked with the access token; refresh returned new tokens and the old access token gave 401; wrong password 401 |

The server was stopped after the run. This proves the real HTTP path, auth,
SSE streaming, tenant scope and error mapping. The backend was an echo, so this
is **not** evidence of a real model answer.

## Cloud provider tests (`packages/providers/test/cloud.test.ts`)

Covered with fetch stubs:

- SSE stream: text deltas, tool call, done with usage; request headers
  (`authorization`, `x-kia-request-id`, `accept`) and body (messages, tools,
  temperature, maxTokens, stream).
- `chat()` collects text and tool calls.
- Transport failure → `provider_unavailable` with a `kia doctor` hint.
- HTTP 401/403 → `unauthorized`, 402 → `quota_exceeded`, 404 → `model_not_found`,
  429 → `rate_limited`, 400 → `invalid_request`, 500/503 → `provider_unavailable`.
- In-stream error event → error event with the given code.
- Caller abort → `cancelled`.
- `/v1/models` capability mapping; `/v1/embeddings` request, validation, empty
  input; `/v1/health`; no `Authorization` header when no key is set.

Fake gateway only. **No real cloud model call was made.**

## Manual smoke runs (cloud path, no server)

| Command                                                  | Result                                                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `KIA_CLOUD_API_URL=http://127.0.0.1:9 kia doctor`        | `[fail] Cloud API: Could not reach the Kia.AI cloud API. Check your internet connection and the service address, then run \`kia doctor\`.` |
| `KIA_CLOUD_API_URL=http://127.0.0.1:9 kia models`        | same normalized error, exit 1                                                                                                              |
| `KIA_CLOUD_API_URL=http://127.0.0.1:9 kia models pull x` | explains that pull/remove/load/unload apply to the local development engine only                                                           |
| `kia help`                                               | lists `KIA_CLOUD_API_URL`, `KIA_CLOUD_API_KEY`, `KIA_PROVIDER`                                                                             |

## Manual smoke run against a local mock gateway (not a real model)

A temporary Bun HTTP server on `127.0.0.1:18999` answered `/v1/health`,
`/v1/models`, and `/v1/chat/stream` (two Persian SSE text events, done with
usage, `[DONE]`). Results with `KIA_CLOUD_API_URL=http://127.0.0.1:18999`:

| Command                          | Result                                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `kia doctor`                     | `[ok] Cloud API: cloud 0.1.0-mock at http://127.0.0.1:18999`, `[ok] Models: 1 available`, exit 0 |
| `kia models`                     | lists `kia-chat`, context 32768, tools yes                                                       |
| `kia ask "سلام" --model kia-chat` | printed `سلام از سرویس ابری`, exit 0                                                              |
| `kia ask` with a wrong key       | `The Kia.AI cloud API did not accept your sign-in. Set KIA_CLOUD_API_KEY...`                     |

This proves the client HTTP path, bearer auth, SSE parsing, and error mapping.
It does **not** prove real remote inference; the mock server was deleted after
the run.

## Not tested

- Real remote model chat and streaming, cancellation against a live gateway.
- Real cloud embeddings and re-indexing.
- Remote training, model registry, artifact integrity.
- Tenant isolation (no cloud service exists).
- Windows and macOS installers; Tauri shell.
- Local engine end-to-end run was verified in an earlier session, not re-run
  in this change set.
