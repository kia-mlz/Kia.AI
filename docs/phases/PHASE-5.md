# Phase 5 — KiaDot Design Tokens and Desktop UI

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2027-01-01

## Brand source

The KiaDot Brand Book image was attached to the chat. It is a long poster that
was resized to 256 × 1600 pixels before delivery, so headings, labels, and
exact rules are not readable. What is readable or measurable:

- Dark navy cover with a gold geometric mark and the `KiaDot` wordmark.
- A light application mock area: white cards on a pale surface, purple
  primary action buttons, gold accent buttons and cards, a dark navy card.
- A color section with pastel and strong swatches. The palette below is
  sampled from the image pixels, not guessed.

Colors sampled from the brand book image:

| Token           | Value     | Use                                 |
| --------------- | --------- | ----------------------------------- |
| `--kia-navy`    | `#0C1424` | Text, dark cards, brand cover       |
| `--kia-gold`    | `#F8C860` | Mark, accent button, highlight      |
| `--kia-indigo`  | `#6060F8` | Primary action, links, active state |
| `--kia-blue`    | `#6090F8` | Informational state                 |
| `--kia-mint`    | `#28C890` | Success                             |
| `--kia-green`   | `#108060` | Deep success                        |
| `--kia-coral`   | `#F87040` | Soft warning                        |
| `--kia-red`     | `#E02818` | Error, denied, danger               |
| `--kia-surface` | `#FCFBFE` | Page background                     |
| `--kia-card`    | `#FFFFFF` | Cards and inputs                    |
| `--kia-line`    | `#E8E6F0` | Borders                             |
| `--kia-muted`   | `#6B7185` | Secondary text                      |

The mark (`KiaMark` in `apps/desktop/src/Logo.tsx`) is a new geometric shape
inspired by the gold hexagon mark in the image. It is not a pixel copy. If an
exact logo file is provided later, replace the component and keep the tokens.

## What was built (`apps/desktop`)

- **React 19 + Vite 7** single-page app, RTL Persian, light and dark themes.
  Tokens live in `src/styles.css` as CSS variables.
- **Screens**:
  - **Chat**: session list, model selector, permission mode selector, message
    list, tool activity cards, composer, suggestion chips, empty state.
  - **Brand**: palette swatches with token names and hex values, logo on light,
    dark, and gold cards, type scale, buttons, badges, and cards.
  - **Settings**: model server status, database path and schema version,
    workspace, default model and permission mode, save button.
- **Local API server** (`apps/desktop/server.ts`, Bun on `127.0.0.1:8787`):
  uses the same packages as the CLI.
  - `GET /api/status`, `GET /api/models`, `GET /api/sessions`,
    `GET /api/sessions/:id/messages`, `POST /api/settings`, `POST /api/chat`.
  - Chat runs the real agent runtime with the workspace tools, SQLite session
    history, audit log, and tool-call history. Without Ollama it returns the
    real provider error and recovery hint.
  - Approval dialog is not built yet: tools that need permission are denied
    and shown as denied tool cards. The command fence, workspace boundary,
    secret-file rule, and audit log still apply.
- **Dev workflow**: `bun run --cwd apps/desktop server` and
  `bun run --cwd apps/desktop dev` (Vite on `127.0.0.1:1420` proxies `/api`).
  `bun run --cwd apps/desktop build` produces `apps/desktop/dist`.
- Screenshots: `docs/assets/desktop-chat.png`, `docs/assets/desktop-brand.png`.

## Verification

- `bun run typecheck`, `bun run lint`, `bun test` (218 pass in 14 files),
  `bun run build` (13 packages, including the Vite production build).
- Started the API server and Vite in a temp `KIA_HOME`, opened the app in the
  local browser, and checked the Chat, Brand, and Settings screens with no
  console errors.
- API checks with curl: `/api/status` reported schema version 3 and the model
  server as down; `POST /api/chat` returned the real "could not reach the
  local model server" error and created a saved session.
- Not tested: a real answer from a local model (Ollama is not installed), the
  Tauri desktop shell (Rust is not installed), interactive tool approval in
  the UI.

## Known limitations

- The Tauri shell is not built. The UI is a web app served locally; it is
  ready to be wrapped by Tauri when Rust is available.
- No streaming tokens in the UI yet; the answer appears when the run ends.
- Approval prompts for tools are denied by default in the desktop API.
- The brand book image resolution is low; colors are sampled, and text rules
  such as font family and spacing are design choices, not exact copies.
