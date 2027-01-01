# Phase 1 — Project Foundation

> Historical record. Ollama support was removed and the architecture became
> cloud-first in the V4 change (see `docs/PHASE-0-AUDIT-CLOUD.md`). Text below
> describes the state at the time it was written.

Date: 2026-12-31

## Objectives

Create the monorepo foundation: Bun workspaces, strict TypeScript, lint and
format, tests, CI, license, and core documentation. No product features.

## Architecture decisions

- **Bun workspaces** with packages imported as TypeScript source. No build step
  is needed for development. The `build` script bundles each package to `dist/`
  as a release check.
- **TypeScript 7.1.2** in strict mode with `noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`, and `noUnusedLocals`. TypeScript 7 removed `baseUrl`,
  so cross-package imports use relative `paths` entries in `tsconfig.base.json`.
- **Biome 2.6.12** for lint and format. Configuration was migrated to the
  current schema (`linter.rules.preset`).
- **`@kia/shared`** is the first package. It contains only real, tested code:
  `Result<T, E>` helpers and path resolution for the Kia home, config, database,
  artifacts, and project memory file. `KIA_HOME` lets tests avoid `~/.kia`.
- **CI** runs typecheck, lint, test, and build on Ubuntu with Bun 1.4.2. A
  second job runs `bun audit` and does not fail the build.

## Files created

- `.gitignore`, `package.json`, `tsconfig.base.json`, `tsconfig.json`, `biome.json`
- `LICENSE` (Apache-2.0)
- `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`
- `docs/PHASE-0-AUDIT.md`, `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, `docs/DEVELOPMENT.md`
- `.github/workflows/ci.yml`
- `packages/shared/package.json`, `packages/shared/README.md`
- `packages/shared/src/{index,paths,result}.ts`
- `packages/shared/test/paths.test.ts`
- `bun.lock` (generated)

## Files modified

None. The repository was empty.

## Tests executed

```bash
bun install
bun run check   # typecheck, lint, test, build
```

## Test results

- Passed: typecheck (`tsc --noEmit`), 9 unit tests in 1 file, build of
  `@kia/shared`, lint and format check (20 files).
- Failed: none.
- Blocked: none.
- Not tested: GitHub Actions workflow (not run on GitHub), desktop build
  (no desktop app yet), `bun audit` (network to the registry was slow on this
  machine).

The first install stalled on a slow link to the npm registry. A second install
completed with exit code 0. `bun.lock` is present for `--frozen-lockfile` in CI.

## Security review

- No runtime dependencies.
- No secrets, no machine-specific paths, and no network calls in code.
- Tests never write to `~/.kia`.

## Known limitations

- The desktop target is Tauri, but Rust is not installed on the development
  machine. The desktop app cannot be built until Rust is installed.
- `bun audit` in CI is non-blocking until the registry connection is stable.
- GitHub repository description and license display still need to be set in the
  repository settings.

## Remaining work

- `git push` of the first commit. Push access was not checked.
- Phase 2: `ModelProvider` interface, Ollama adapter, `FakeProvider`, model
  discovery, streaming, error handling.

## Acceptance criteria

| Criterion                     | Status                         |
| ----------------------------- | ------------------------------ |
| Clean install (`bun install`) | Passed                         |
| Typecheck in strict mode      | Passed                         |
| Lint and format               | Passed                         |
| Initial tests                 | Passed (9/9)                   |
| Build                         | Passed                         |
| CI configuration              | Present, not yet run on GitHub |
| License and documentation     | Present                        |

Phase 1 meets its acceptance criteria locally. Phase 2 can start.
