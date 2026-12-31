# @kia/models

Hardware-aware model management for Kia.AI. It reports which models fit the
machine, downloads a model only after the user confirms, and removes models
only after the user confirms.

## Resource profiles

| Profile    | Reserve for OS | Max model share | Use                                  |
| ---------- | -------------- | --------------- | ------------------------------------ |
| `low`      | 6 GB           | 50% of the rest | Small models, keep the machine light |
| `balanced` | 6 GB           | 60% of the rest | Default                              |
| `high`     | 4 GB           | 75% of the rest | One large model when memory allows   |

A model is `good` (under 90% of the budget), `tight` (up to 100% of the
budget), or `no` (over the budget). The estimate adds quantized weights,
15% runtime overhead, and a 4096-token KV cache. It is a planning estimate,
not a measured number.

## Usage

```ts
import { ModelManager } from "@kia/models";
import { OllamaProvider } from "@kia/providers";

const manager = new ModelManager({
  provider: new OllamaProvider(),
  profile: "balanced",
});

const report = await manager.report(); // installed models + fit
await manager.pull("llama3.2:3b", {
  confirmed: true, // required
  onProgress: (p) => console.log(p.status, p.completedBytes, p.totalBytes),
});
await manager.remove("llama3.2:3b", { confirmed: true });
```

`pull` without `confirmed: true` fails with `consent_required`. A model that
does not fit the profile fails with `incompatible`. Too little disk fails
with `insufficient_disk`. No download starts automatically.

## Test

```bash
bun test packages/models
```
