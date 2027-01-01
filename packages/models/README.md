# @kia/models

Hardware facts, resource profiles, and model fit reports for Kia.AI.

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
import { detectHardware, fitModel, formatBytes } from "@kia/models";

const hardware = await detectHardware();
const fit = fitModel(modelInfo, hardware.totalMemoryBytes, "balanced");
console.log(fit.status, fit.reasons, formatBytes(hardware.totalMemoryBytes));
```

The local model download/remove/load commands belong to `@kia/engine` (local
development engine). Cloud models are managed by the Kia.AI service, not on
this computer.

## Test

```bash
bun test packages/models
```
