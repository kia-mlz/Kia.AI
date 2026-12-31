# Changelog

All notable changes to Kia.AI are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
The project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Phase 1 foundation: Bun workspace monorepo with strict TypeScript.
- `@kia/shared` package with `Result` helpers and Kia home/config/database path
  resolution (`KIA_HOME` override for tests).
- Biome lint and format configuration, root `check` script.
- GitHub Actions CI: typecheck, lint, test, build, and dependency audit.
- Apache-2.0 license and project documentation.
