# @kia/shared

Small types and helpers used by all Kia.AI packages.

## API

### Paths

```ts
import { kiaHome, configPath, databasePath, artifactsDir, projectMemoryPath } from "@kia/shared";

kiaHome(); // ~/.kia, or $KIA_HOME when set
configPath(); // ~/.kia/config.toml
databasePath(); // ~/.kia/kia.sqlite
artifactsDir(); // ~/.kia/artifacts
projectMemoryPath("/repo"); // /repo/KIA.md
```

`KIA_HOME` overrides the home directory. Relative values are resolved to an
absolute path. Empty or blank values are ignored. These functions do not create
folders.

### Result

```ts
import { ok, err, toError, type Result } from "@kia/shared";

function parse(input: string): Result<number, string> {
  const n = Number(input);
  return Number.isFinite(n) ? ok(n) : err("not a number");
}

toError("boom").message; // "boom"
```

Use `Result` for failures that callers must handle, such as a missing model or a
denied permission. Use exceptions for programming errors.

## Test

```bash
bun test packages/shared
```
