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

| Variable                | Default                  | Purpose                |
| ----------------------- | ------------------------ | ---------------------- |
| `KIA_HOME`              | `~/.kia`                 | Data folder (database) |
| `OLLAMA_HOST`           | `http://127.0.0.1:11434` | Local model server     |
| `KIA_DESKTOP_PORT`      | `8787`                   | API port               |
| `KIA_DESKTOP_WORKSPACE` | current folder           | Workspace for tools    |

Build the static UI with `bun run --cwd apps/desktop build` (output in
`apps/desktop/dist`).

## Brand

Colors and styles come from the KiaDot Brand Book image (see
`docs/phases/PHASE-5.md`). Tokens are CSS variables in `src/styles.css`. The
gold mark is a new SVG (`src/Logo.tsx`) inspired by the brand book.

## Screens

- **Chat**: sessions, model, permission mode, messages, tool activity cards.
- **Brand**: palette, logo, type, buttons, badges, cards.
- **Settings**: model server status, database, workspace, defaults.

## Limits

- Tools that need approval are denied in this version (no approval dialog).
- Answers appear when the run ends (no token streaming).
- The Tauri shell is not built yet; Rust is required for it.
