# Development Guide

## Tools

| Tool       | Version                      | Use                                   |
| ---------- | ---------------------------- | ------------------------------------- |
| Bun        | 1.3 or newer (CI uses 1.4.2) | Runtime, package manager, test runner |
| TypeScript | Installed by `bun install`   | Type checking                         |
| Biome      | Installed by `bun install`   | Lint and format                       |
| Git        | Any recent version           | Source control                        |

A Rust toolchain is needed only for the Tauri desktop shell. For the cloud
backend set `KIA_CLOUD_API_URL` and `KIA_CLOUD_API_KEY`; without them the CLI
uses the local development engine.

## Setup

```bash
bun install
```

## Checks

```bash
bun run typecheck   # tsc --noEmit over all packages
bun run lint        # biome check (lint + format)
bun run format      # biome check --write (fix lint and format)
bun test            # unit tests
bun run build       # bundle each package to dist/
bun run check       # all of the above, in order
```

Run the smallest check that covers your change. Run `bun run check` before a
commit.

## Run the CLI

```bash
bun apps/cli/src/main.ts doctor          # database, workspace, cloud API or local engine
bun apps/cli/src/main.ts chat --workspace .
```

Use `KIA_HOME=/tmp/kia-test` to keep a test run out of `~/.kia`. See
[apps/cli/README.md](../apps/cli/README.md).

## Packages

Each package lives in `packages/<name>` and has:

```text
packages/<name>/
├── package.json     # name @kia/<name>, exports ./src/index.ts, build script
├── src/             # source, entry point src/index.ts
├── test/            # bun tests (*.test.ts)
└── README.md        # purpose, public API, examples
```

To add a package:

1. Create the folder and `package.json` with name `@kia/<name>`.
2. Export the public API from `src/index.ts`.
3. Add a path mapping in `tsconfig.base.json` if other packages import it.
4. Run `bun install` to link the workspace package.
5. Add a README and at least one test.

## Test rules

- Tests must not need a real model, a GPU, or the network.
- Use `FakeProvider` and `FakeMediaBackend`.
- Tests must not write to `~/.kia`. Set `KIA_HOME` to a temporary folder.
- A fake result must never be able to pass as a real one.

## Environment variables

| Variable            | Use                                                                 |
| ------------------- | ------------------------------------------------------------------- |
| `KIA_HOME`          | Override the Kia home directory (default `~/.kia`). Tests use this. |
| `KIA_CLOUD_API_URL` | Cloud API base URL. When set, `CloudProvider` is used.              |
| `KIA_CLOUD_API_KEY` | Bearer key for the cloud API (never commit it).                     |
| `KIA_PROVIDER`      | `cloud`, `native` (local dev engine), or `fake`.                    |

## Git

- Keep `main` stable. Use a branch for larger changes.
- Do not commit secrets, `.env` files, databases, or generated media.
- Do not force-push.
