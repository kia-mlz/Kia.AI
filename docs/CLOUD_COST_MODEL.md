# Cloud Cost Model

Status: planning document. **No resource is provisioned.** Every number below
is an order-of-magnitude planning estimate, not a quote. Confirm current prices
with the chosen provider before approving anything.

## Cost drivers

| Driver                                        | Unit                    | Notes                                                 |
| --------------------------------------------- | ----------------------- | ----------------------------------------------------- |
| GPU inference (24 GB class, 7–8B 4-bit model) | GPU-hour                | main cost; must scale to zero when idle               |
| GPU training (LoRA/QLoRA)                     | GPU-hour + storage      | bounded jobs only, approval required                  |
| Embeddings                                    | CPU-hour or GPU-hour    | one-time per chunk, then on change                    |
| API / worker instances                        | instance-hour           | small                                                 |
| Managed PostgreSQL (+ pgvector)               | instance-hour + storage | small at start                                        |
| Object storage (snapshots, weights, adapters) | GB-month                | weights are large; keep out of Git                    |
| Egress / bandwidth                            | GB                      | desktop clients only receive answers and cited chunks |

## Scenarios

Assumptions: one region; 7–8B 4-bit model on one 24 GB GPU; 2 desktop users in
development/staging; synthetic test data.

| Scenario           | Composition                                                                   | Estimate per month  |
| ------------------ | ----------------------------------------------------------------------------- | ------------------- |
| Development        | local dev engine + `FakeProvider`, no cloud GPU                               | $0                  |
| Limited staging    | small API + managed Postgres + object store (few GB) + GPU for ~20 h of tests | tens of USD         |
| Minimum production | 1 always-on 24 GB GPU + API + Postgres + object store                         | several hundred USD |
| Growth             | 2–4 GPUs with autoscaling, replicas, backup storage, egress                   | low thousands USD   |

## Required controls before provisioning

1. Hard monthly spending ceiling per cloud project; alert at 50/80/100 %.
2. Idle shutdown / scale-to-zero for GPU workers; queue concurrency limits.
3. Per-user token and request quotas, enforced before inference.
4. Request size, context, and output-token caps.
5. Bounded ingestion: page/depth/size limits, per-domain rate limits.
6. Bounded training: estimate before dispatch; approval when over threshold.
7. Usage events recorded per request (tokens, GPU seconds, storage).
8. Emergency stop that pauses workers, queues, and GPU instances.

## Cost recording (to build with the API)

Each usage event: `tenant_id`, `user_id`, `project_id`, `request_id`,
`model_deployment`, `prompt_tokens`, `completion_tokens`, `gpu_seconds`,
`estimated_cost_usd`, `created_at`. The desktop usage screen shows these per
account with the current month total against the cap.

## Approval rule

No paid resource is created until the user approves a written estimate with
the ceiling. ADR-007.
