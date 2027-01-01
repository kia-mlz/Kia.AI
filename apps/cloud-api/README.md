# @kia/cloud-api

Kia.AI cloud API gateway, contract `v1`. This is the first part of the cloud
backend foundation. It runs on Bun as a **development server**: it handles
authentication by API key, tenant scope, rate limits, monthly token quota,
request validation, the SSE chat stream, embeddings, and usage events.

It is **not** a production GPU service. The inference backend is either a
clearly marked echo (`KIA_CLOUD_BACKEND=dev-echo`, the default) or the local
llama.cpp development engine (`KIA_CLOUD_BACKEND=native`). A real cloud model
worker needs an approved GPU and budget first.

## Run

```bash
KIA_CLOUD_KEYS=devkey:dev KIA_HOME=/tmp/kia-cloud \
  bun apps/cloud-api/src/main.ts
```

Then point a client at it:

```bash
KIA_CLOUD_API_URL=http://127.0.0.1:8790 KIA_CLOUD_API_KEY=devkey \
  bun apps/cli/src/main.ts doctor
KIA_CLOUD_API_URL=http://127.0.0.1:8790 KIA_CLOUD_API_KEY=devkey \
  bun apps/cli/src/main.ts ask "hello" --model dev-echo-chat --workspace .
```

The echo backend answers inside `[dev-echo]` and says that no model is running.

## Environment

| Variable                        | Default                  | Use                                                                                 |
| ------------------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| `KIA_CLOUD_KEYS`                | required                 | `key:tenant,key2:tenant2`. Keys are bearer tokens; tenants separate data and limits |
| `KIA_CLOUD_HOST`                | `127.0.0.1`              | Listen address. Keep it on loopback for development                                 |
| `KIA_CLOUD_PORT`                | `8790`                   | Listen port                                                                         |
| `KIA_CLOUD_DB`                  | `$KIA_HOME/cloud.sqlite` | SQLite file for usage events (local/dev only; PostgreSQL is the target)             |
| `KIA_CLOUD_BACKEND`             | `dev-echo`               | `dev-echo` or `native` (local llama.cpp engine)                                     |
| `KIA_CLOUD_RPM`                 | `60`                     | Requests per tenant per minute                                                      |
| `KIA_CLOUD_MONTHLY_TOKEN_QUOTA` | none                     | Monthly token quota per tenant                                                      |
| `KIA_CLOUD_PUBLIC_URL`          | `http://127.0.0.1:8790`  | Base URL in email links (verification, password reset)                              |

## Endpoints

| Call                            | Auth | Behaviour                                                                                                       |
| ------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| `GET /v1/health`                | no   | `{ ok, version, contract: "v1" }`                                                                               |
| `GET /v1/models`                | yes  | Models offered by the backend with capability flags                                                             |
| `POST /v1/chat/stream`          | yes  | SSE: `text`, `tool_call`, `done` (with usage), `error`, then `[DONE]`                                           |
| `POST /v1/embeddings`           | yes  | `{ embeddings, model, dimensions }`                                                                             |
| `POST /v1/auth/login`           | no   | `{ email, password, deviceName? }` returns short-lived `accessToken`, rotating `refreshToken`, session and user |
| `POST /v1/auth/refresh`         | no   | `{ refreshToken }` rotates both tokens; the old refresh token stops working                                     |
| `POST /v1/auth/logout`          | no   | `{ refreshToken }` revokes that device session                                                                  |
| `GET /v1/auth/me`               | yes  | Tenant, user, session or key behind the token                                                                   |
| `GET /v1/auth/sessions`         | yes  | Device sessions of the signed-in user (`current` marks this one)                                                |
| `DELETE /v1/auth/sessions/<id>` | yes  | Revoke one device session of the signed-in user                                                                 |
| `POST /v1/auth/verify/request`  | no   | `{ email }` sends a verification link if the account exists; always `{ ok: true }`                              |
| `POST /v1/auth/verify/confirm`  | no   | `{ token }` marks the email verified; single use                                                                |
| `POST /v1/auth/password/forgot` | no   | `{ email }` sends a reset link if the account exists; always `{ ok: true }`                                     |
| `POST /v1/auth/password/reset`  | no   | `{ token, password }` sets a new password and signs out every device session                                    |
| `GET /v1/auth/keys`             | yes  | List the signed-in account's API keys (metadata only, never the key)                                            |
| `POST /v1/auth/keys`            | yes  | `{ label? }` creates an API key (`kia_...`); the raw key is returned once                                       |
| `DELETE /v1/auth/keys/<id>`     | yes  | Revoke one API key of the signed-in account                                                                     |
| `GET /verify-email?token=...`   | no   | HTML page with a confirm button for the email link                                                              |
| `POST /verify-email`            | no   | Form submit of that page (URL-encoded `token`); confirms the email or shows an error page                       |
| `GET /reset-password?token=...` | no   | HTML form for a new password                                                                                    |
| `POST /reset-password`          | no   | Form submit (`token`, `password`, `confirm`); sets the new password or shows an error page                      |

Bearer tokens can be: a platform key from `KIA_CLOUD_KEYS` (development), an
account API key (`kia_...`), or a session access token (`kat_...`).

API key management (`/v1/auth/keys*`) needs a sign-in session (`kat_...`). An
API key or a platform key gets `403 forbidden`: a leaked API key cannot create
or revoke other keys.

Errors are JSON `{ "error": { "code", "message" } }` with HTTP status:
`400` invalid request, `401` bad key, `402` quota used up, `404` unknown
endpoint or model, `405` wrong method, `413` body too large, `429` rate limit,
`503` backend not ready. Every response carries `x-kia-request-id`.

The model only proposes tool calls; the gateway never executes tools.

## Accounts and sessions

There is no open sign-up. An operator creates users and API keys with the admin
tool on the server's own database (`KIA_CLOUD_DB`):

```bash
bun apps/cloud-api/src/admin.ts create-user home ali@example.com "correct horse"
bun apps/cloud-api/src/admin.ts create-key ali@example.com laptop   # key shown once
bun apps/cloud-api/src/admin.ts list-keys ali@example.com
bun apps/cloud-api/src/admin.ts revoke-key ali@example.com <key-id>
bun apps/cloud-api/src/admin.ts list-sessions ali@example.com
bun apps/cloud-api/src/admin.ts revoke-session ali@example.com <session-id>
```

Sign-in and session rules:

- Passwords are hashed with Argon2id (`Bun.password`); raw passwords are never stored.
- API keys, access tokens, and refresh tokens are stored as SHA-256 hashes only.
  Raw values appear once in the response.
- Access tokens last 15 minutes. Refresh tokens last 30 days and rotate on every
  refresh: the old refresh token and the old access token stop working.
- Logout revokes the device session. Each user can list and revoke their own
  device sessions. A revoked session cannot refresh or call the API.
- 10 failed sign-ins for one email within 15 minutes return `429`.
- The tenant always comes from the token, never from the request body.

## Code

- `src/gateway.ts` — `createGateway(options)`: transport-free request handler.
- `src/dev-echo.ts` — `DevEchoProvider`: development backend, no model.
- `src/main.ts` — env parsing and `Bun.serve`.
- `test/gateway.test.ts` — auth, tenancy, quotas, rate limits, SSE, embeddings,
  usage events, and a `CloudProvider` client against the gateway.

## Email verification and password reset

- `POST /v1/auth/verify/request` creates a 24-hour token (`kev_...`, stored
  hashed) and sends a link to `/verify-email?token=...` under
  `KIA_CLOUD_PUBLIC_URL`.
- `POST /v1/auth/password/forgot` creates a 30-minute token (`krp_...`, stored
  hashed) and sends a link to `/reset-password?token=...`. A successful reset
  ends every device session of the account.
- Both request endpoints answer `{ ok: true }` for known and unknown emails, so
  they do not reveal which accounts exist. Each email address can request 3
  links per 15 minutes (429 after that).
- Only the newest link per account and purpose works. Links work once.
- Delivery uses `DevMailer` (development): it prints `[dev-mail] ...` to the
  server log and keeps the message in memory. No email leaves the machine. A
  real email provider needs approval and credentials first.
- The links point to `/verify-email?token=...` and `/reset-password?token=...`
  under `KIA_CLOUD_PUBLIC_URL`. The gateway serves these two pages itself as
  plain HTML forms (no script runs in the browser); a form post shows a
  Persian result page. Responses send `cache-control: no-store`,
  `referrer-policy: no-referrer`, `x-frame-options: DENY`, and a
  `content-security-policy` of `default-src 'none'` with inline styles and
  `form-action 'self'` only. Tokens must match `[A-Za-z0-9_-]{16,200}`;
  anything else gets an error page and is never placed in the HTML.
- Sign-in does not require a verified email in this development server.
  `/v1/auth/me` and the login response include `emailVerified`.

## Not in this server yet

- Two-factor sign-in, a real email provider.

- PostgreSQL, pgvector, object storage, durable queue, background workers.
- Model registry, deployment control plane, billing.
- TLS termination and a reverse proxy (deployment concern).

These need an approved cloud account and budget. See `docs/CLOUD_ARCHITECTURE.md`.
