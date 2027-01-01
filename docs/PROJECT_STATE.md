# Project State

Updated: 2027-01-01

## Current phase

V4 cloud-first transition, Phase 0 (audit) and the client-side cloud adapter
are done. The cloud services themselves (API gateway, remote inference,
PostgreSQL/pgvector, object store, queue, workers) are **not built** and need an
approved cloud account and budget first.

Done in this change set:

- Phase 0 audit: `docs/PHASE-0-AUDIT-CLOUD.md`.
- Cloud architecture, decisions, cost model, security, data flow, inference:
  `docs/CLOUD_ARCHITECTURE.md`, `docs/ARCHITECTURE_DECISIONS.md`,
  `docs/CLOUD_COST_MODEL.md`, `docs/SECURITY_BOUNDARIES.md`,
  `docs/DATA_FLOW.md`, `docs/INFERENCE_AND_MODEL_SERVING.md`.
- `CloudProvider` in `@kia/providers`: HTTPS/SSE client for the `v1` gateway
  contract (chat stream, tool calls, cancellation, embeddings, models, health).
- **Ollama removed completely**: adapter, `ModelManager` (pull/load/unload over
  the Ollama API), CLI and desktop wiring, help text, docs, site.
- CLI and desktop API select the cloud backend when `KIA_CLOUD_API_URL` is set
  and fall back to the local llama.cpp engine as development mode.
- Cloud API gateway development server (`apps/cloud-api`, contract `v1`):
  bearer API keys from env, tenant scope, rate limits, monthly token quota,
  request validation, SSE chat stream, embeddings, usage events. Backend is a
  marked echo (`dev-echo`) or the local engine (`native`).
- Storage schema v5: `usage_events` table and `UsageStore` (tokens per request
  per tenant).
- Accounts and sessions (schema v6): `AuthStore` with Argon2id passwords, hashed
  API keys, 15-minute access tokens, 30-day rotating refresh tokens, per-device
  sessions with list/revoke, and `apps/cloud-api/src/admin.ts` for operator
  tasks. Gateway endpoints: `/v1/auth/login`, `/v1/auth/refresh`,
  `/v1/auth/logout`, `/v1/auth/me`, `/v1/auth/sessions`, `DELETE
  /v1/auth/sessions/<id>`; 10 failed logins per email per 15 minutes return 429.
- Email verification and password reset (schema v7): `auth_one_time_tokens`
  with hashed single-use `kev_` / `krp_` tokens, `auth_users.email_verified_at`,
  `/v1/auth/verify/request`, `/v1/auth/verify/confirm`,
  `/v1/auth/password/forgot`, `/v1/auth/password/reset`; a reset ends every
  device session; `DevMailer` prints links in development.
- Desktop cloud account (`apps/desktop/cloud-session.ts`): sign in, account
  view, device session list and revoke, sign out. The local API exposes
  `/api/account`, `/api/account/login`, `/api/account/logout`,
  `/api/account/sessions`, `DELETE /api/account/sessions/<id>`; the Settings
  screen has the «حساب ابری Kia.AI» card. Tokens live in server memory only
  (no disk or keychain storage yet) and refresh automatically.
- Self-service API keys: gateway `GET/POST /v1/auth/keys`,
  `DELETE /v1/auth/keys/<id>` (sign-in session only; an API key or platform
  key gets 403 `forbidden`), desktop API `/api/account/keys*`, and the API key
  section in the account card (list, create with one-time reveal, revoke).
- Email link pages served by the gateway (`apps/cloud-api/src/pages.ts`):
  `GET/POST /verify-email` and `GET/POST /reset-password` as plain HTML forms
  (no scripts), strict CSP, `no-store`, `no-referrer`, `DENY` framing, token
  pattern check, escaped output. Desktop account card: «ارسال لینک تأیید ایمیل»
  button and «رمز عبور را فراموش کردی؟» in the sign-in form
  (`/api/account/verify/request`, `/api/account/password/forgot`).

Previous local-first work (kept): agent runtime, permissions, tools, coding
workflow, SQLite storage, memory extraction, semantic search, skills/MCP/hooks/
plugins, media interfaces, local engine (`@kia/engine`), continuous learning
(`@kia/learning`), optional manual MLX fine-tuning (`@kia/training`), KiaDot
desktop UI (React + Vite) with a local Bun API server.

## Verified checks (macOS arm64, Bun 1.5.0)

- `bun run typecheck`: pass
- `bun run lint`: pass (199 files)
- `bun test`: **280 pass, 0 fail** (25 files)
- `bun run build`: pass (packages plus Vite desktop bundle built)
- Cloud path smoke with no server (`KIA_CLOUD_API_URL=http://127.0.0.1:9`):
  `kia doctor` prints `[fail] Cloud API: Could not reach the Kia.AI cloud API...`;
  `kia models` prints the normalized error; `kia models pull x` explains that
  pull is for the local development engine only.
- Gateway dev server over real HTTP (`bun apps/cloud-api/src/main.ts`, echo
  backend) with the CLI client: `kia doctor` ok (`cloud 0.1.0`, 2 models),
  `kia models` lists `dev-echo-chat`/`dev-echo-embed`, `kia ask "سلام"` prints
  the `[dev-echo]` answer, a wrong key gives the sign-in error.
- Accounts smoke over real HTTP: admin `create-user` and `create-key`; gateway
  login; `/v1/auth/me`; CLI `doctor` and `ask` with the session access token;
  refresh rotation (old access token then 401); wrong password 401.
- Not tested: a real cloud model reply (no GPU service), cloud embeddings from
  a real model, production auth, PostgreSQL, Windows/macOS packaging.
- Desktop account smoke over real HTTP (cloud mode, dev gateway, no API key):
  `/api/account` shows cloud configured and signed out; wrong password gives
  401; sign in gives 200 and `signedIn: true`; `/api/account/sessions` lists the
  `MacBook` session; `/api/status` reports backend `cloud`; `/api/models` lists
  `dev-echo-chat`; `/api/chat` returns the `[dev-echo]` answer through the
  session token; logout gives 200 and `/api/account/sessions` then gives 401.
- API key smoke over real HTTP (desktop API + dev gateway): sign in; create
  key `laptop-cli` returns `kia_...`; list hides the raw key; the key works on
  gateway `/v1/models` (200); revoke gives `revoked: true`; the revoked key
  gets 401.
- Email link page smoke over real HTTP (dev gateway): verify request and
  forgot return `{ ok: true }`; the links in the dev mail log return 200
  `text/html` with `cache-control: no-store` and the strict CSP; the verify
  form gives 200, a second submit gives 400; the reset page gives 200; a
  password mismatch gives 400; a correct reset gives 200; login with the new
  password gives 200 and with the old password 401; a `<script>` token gives
  400 and the script text is not in the page.
- The desktop account card (sessions, API key section, verification and reset
  buttons) was not viewed in a browser preview.

## Known bugs and gaps

- The gateway is a development server: accounts and usage events live in
  SQLite and there is no TLS. Email links go through the in-memory `DevMailer`
  (no real email provider yet). Platform keys from `KIA_CLOUD_KEYS` bypass user
  accounts. Sign-in does not require a verified email yet.
- No remote inference service yet: the dev gateway backend is an echo or the
  local engine, not a cloud GPU deployment.
- No PostgreSQL/pgvector, object store, queue, or background workers.
- GitHub account is a personal User account: GitHub-hosted GPU larger runners
  are not available. A separate cloud GPU provider is required (approval first).
- Desktop: no Tauri shell, no token streaming, tools that need permission are
  denied (no approval dialog). Client is not yet a thin cloud client.
- Brand: official logo asset is missing; the current mark approximates a
  low-resolution brand image.
- Local MLX fine-tuning (`kia train`) is a manual Apple-Silicon experiment and
  not the V4 training path.
- CI runs only on `ubuntu-latest`; no Windows/macOS matrix yet; Actions are not
  pinned to commit SHAs.
- Usage/cost accounting is not implemented (no `usage_events`).

## Pending decisions and blockers (need user approval)

1. Cloud provider, region, credentials, and monthly spending ceiling. Accounts
   exist only in the local dev SQLite store so far.
2. Host for the API gateway / application service and the GPU inference worker
   (the gateway dev server runs locally; production hosting is not set up).
3. PostgreSQL + pgvector and object store provisioning and backup policy.
4. Official brand assets; Apple Developer ID / Windows signing certificate.
5. Decision if GitHub larger runners are wanted (would need a GitHub
   organization on Team/Enterprise Cloud; not recommended for this stage).

## Publishing rule

Per Master Prompt V4.1, section 0.1, every verified change set is committed
directly on `main` and pushed to `origin/main`
(`https://github.com/kia-mlz/Kia.AI.git`) before the next change set starts.
Run local checks (`bun run check` for code changes) before the push. Verify
that the remote `main` SHA equals the local commit and that the CI workflow
for that commit passes. Never force-push. Never commit `node_modules`, `dist`,
databases, model weights, datasets, or `.env` files.

## Delivery log (V4.1 direct-main workflow)

- `daf5af541a18ab4764c16788616acb86f2f6b331` — pushed and verified on
  `origin/main` (2027-01-01). CI: `check` failed in `bun test`; `audit` passed.
  Local `bun run check` passed (261 tests). The failure came from 5 MLX trainer
  tests in `packages/training/test/training.test.ts` (from `c8d0abf`) that
  expect macOS on Apple Silicon and fail on the Linux runner.
- `2305e27767d98c2e54010909088306b01492c67c` — pushed and verified. CI:
  `check` success, `deploy` success, `audit` success. Fix: MLX trainer tests
  inject a darwin/arm64 platform override. Local training tests 14 pass; lint
  and typecheck pass.
- `e550c32110219477c2e9c05165b04d5e6d20b1bd` — pushed and verified. CI:
  `check` failed in `bun run lint` (Markdown table format in this file);
  `audit` passed. Fixed in the next commit (this list format).
- `c4c4c50999a3a35d56aef86ce92f07f303aef257` — pushed and verified. CI:
  `check` success, `deploy` success, `audit` success. Email verification and
  password reset (schema v7, gateway routes, `DevMailer`). Local
  `bun run check` passed (267 tests); real HTTP smoke of verify and reset on
  the dev gateway passed.
- `6a5f4643a138e08b9ebfdd233043c3e7284b07f1` — pushed and verified. CI:
  `check` success, `deploy` success, `audit` success. Desktop cloud account
  (sign in, device sessions, sign out). Local `bun run check` passed (271
  tests); real HTTP smoke of the desktop API against the dev gateway passed.
  The account card was not viewed in a browser.
- `43bdfb926344efb34ca5786ee25ae24134de42b9` — pushed and verified. CI:
  `check` success, `deploy` success, `audit` success. Self-service API keys
  (gateway `/v1/auth/keys*`, desktop `/api/account/keys*`, account card
  section). Local `bun run check` passed (274 tests); real HTTP smoke of key
  create, use, and revoke passed. The account card was not viewed in a
  browser.
- `5ebaa46b55bbc7915584b38449d78eef3ea603e0` — pushed and verified. CI:
  `check` success, `deploy` success, `audit` success. Email link pages
  (`/verify-email`, `/reset-password`) and desktop resend/forgot actions.
  Local `bun run check` passed (280 tests); real HTTP smoke of the pages,
  forms, and security headers passed. The account card was not viewed in a
  browser.

## GitHub Pages and Deployments

- `.github/workflows/pages.yml` publishes `site/` with GitHub Pages on every
  push to `main` (and on manual run).
