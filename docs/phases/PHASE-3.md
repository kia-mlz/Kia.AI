# Phase 3 — Agent Runtime

Date: 2026-12-31

## Objectives

Build a UI-independent agent loop with explicit states, hard limits,
cancellation, retries, permission gating, and execution events.

## Implemented

- `@kia/agent-runtime`: `AgentRuntime`, state machine (`ALLOWED_TRANSITIONS`),
  `AgentError`, limits (`maxSteps`, `maxToolCalls`, `maxRetries`,
  `maxDurationMs`, `maxToolOutputChars`), `ToolInvoker` contract,
  `PermissionGate`, events.
- Flow: plan context → stream from the model → validate → execute tool calls →
  return results inside a `<tool_result>` element → repeat.
- Retry on retryable provider errors with exponential backoff and a
  `recovering` state. No retry on non-retryable errors.
- A tool that returns `needs_permission` moves the run to
  `waiting_for_permission`; the gate decides, and the tool runs again with
  `approved: true` only after an allow. Without a gate, the call is denied.
- Invalid state transitions throw `InvalidStateTransitionError`.
- Every model request receives a copy of the message list, so a provider cannot
  change the run's history.

## Tests

- `bun test packages/agent-runtime`: 20 tests passed. Covers plain answers,
  multi-step tool use, permission allow and deny, unknown tools, step and
  tool-call limits, retry then success, retry exhaustion, non-retryable errors,
  empty answers, cancellation before start and during the run, cancellation
  while waiting for permission, output capping, throwing tools, busy rejection,
  and the transition table.
- Tools in these tests are in-memory doubles. Real tools are tested in Phase 4.

## Known limitations

- Planning is context preparation only. There is no separate planner model call
  or plan editing yet.
- Checkpoints (resume after restart) are not implemented. They depend on
  storage (Phase 6).
- Tool calls in one assistant message run one after another, not in parallel.
