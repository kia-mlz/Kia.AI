# Contributing to Kia.AI

Kia.AI is maintained by one developer, but contributions are welcome.

## Workflow

1. Open an issue that describes the problem or the feature.
2. Fork the repository and create a branch from `main`.
3. Make a small, focused change. Add tests for new logic.
4. Run `bun run check` and make sure it passes.
5. Open a pull request. Describe what changed and how you tested it.

## Rules

- Write TypeScript in strict mode. Do not use `any` without a comment that
  explains why.
- Keep the agent core free of UI, provider, and media-backend dependencies.
- Add a dependency only when it is needed. Explain why in the pull request.
- Do not commit secrets, model weights, or generated media.
- Do not change security rules, permissions, or the audit log without a
  design note in `docs/`.
- Report honestly. If you did not test something, say so.

## Commits

Use short messages that say why the change exists:

```text
agent: add retry with backoff for transient provider errors
```

## License

By contributing, you agree that your contributions are licensed under the
Apache-2.0 license.
