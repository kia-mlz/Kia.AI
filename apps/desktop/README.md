# @kia/desktop

KiaDot desktop interface for Kia.AI: a React 19 + Vite 7 app (RTL Persian,
light and dark themes) with a local Bun API server that uses the same packages
as the CLI.

## Run

```bash
# Terminal 1: local API (uses ~/.kia/kia.sqlite and the current folder as workspace)
bun run --cwd apps/desktop server

# Terminal 2: UI on http://127.0.0.1:1420 (proxies /api to 127.0.0.1:8787)
bun run --cwd apps/desktop dev
```

Environment:

| Variable                | Default                           | Purpose                                        |
| ----------------------- | --------------------------------- | ---------------------------------------------- |
| `KIA_HOME`              | `~/.kia`                          | Data folder (database)                         |
| `KIA_CLOUD_API_URL`     | unset                             | Cloud API base URL                             |
| `KIA_CLOUD_API_KEY`     | unset                             | Cloud API key (used until an account signs in) |
| `KIA_PROVIDER`          | `cloud` if URL set, else `native` | Model backend                                  |
| `KIA_DESKTOP_PORT`      | `8787`                            | API port                                       |
| `KIA_DESKTOP_WORKSPACE` | current folder                    | Workspace for tools                            |

Build the static UI with `bun run --cwd apps/desktop build` (output in
`apps/desktop/dist`).

## Cloud account

In cloud mode (`KIA_CLOUD_API_URL` set or `KIA_PROVIDER=cloud`), the Settings
screen has a **حساب ابری Kia.AI** card:

- Sign in with the account email and password (`POST /api/account/login`).
- See the account, tenant, and email verification state (`GET /api/account`).
- List signed-in devices and end another device session
  (`GET /api/account/sessions`, `DELETE /api/account/sessions/<id>`).
- List, create, and revoke API keys for scripts and the CLI
  (`GET /api/account/keys`, `POST /api/account/keys`, `DELETE /api/account/keys/<id>`).
  The new key is shown once and is not stored by the desktop server.
- Resend the verification email when the address is not verified yet
  (`POST /api/account/verify/request`).
- Ask for a password reset link from the sign-in form
  (`POST /api/account/password/forgot`). The answer is the same for known and
  unknown emails.
- Sign out (`POST /api/account/logout`).

After sign-in, the local server calls the cloud API with the account access
token instead of `KIA_CLOUD_API_KEY`. An expired access token is refreshed
automatically. Tokens stay in the memory of the local server: they are not
written to disk, so restarting the server signs the user out. OS keychain
storage is not wired yet.

## Brand

Colors and styles come from the KiaDot Brand Book image (see
`docs/phases/PHASE-5.md`). Tokens are CSS variables in `src/styles.css`. The
gold mark is a new SVG (`src/Logo.tsx`) inspired by the brand book.

## Screens

- **Chat**: sessions, model, permission mode, messages, tool activity cards.
- **Brand**: palette, logo, type, buttons, badges, cards.
- **Resources and models**: manage learning sources (add project folder, GitHub repo, web page, or note; sync one or all; view chunks, last sync, and errors; switch the automatic learning loop on and off with an interval), and install or remove the built-in llama.cpp runtime and GGUF models with a live download progress bar.
- **Settings**: model server status, database, workspace, defaults, cloud account, device sessions, and API keys.

## Limits

- Tools that need approval are denied in this version (no approval dialog).
- Answers appear when the run ends (no token streaming).
- The Tauri shell is not built yet; Rust is required for it.
