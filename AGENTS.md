# Working on this repo

Built from the Valxel template for a product's client libraries. README.md explains the design;
this file is what to know before changing it.

## Commands

```bash
cd typescript && npm ci && npm run format:check && npm run typecheck && npm test
cd python && uv sync && uv run ruff check . && uv run ruff format --check . && uv run mypy && uv run pytest
```

Run both before you call a change done. After changing `api/openapi.yaml`, regenerate: `npm run
generate` and `uv sync --reinstall-package example-sdk` (CI always starts fresh).

## Where a change goes

| To change | Edit |
| --- | --- |
| The API the clients call | `api/openapi.yaml` (the generated code isn't committed) |
| Sign-in, retries (TypeScript) | `typescript/src/index.ts` |
| Sign-in, retries (Python) | `python/src/example_sdk/__init__.py` |
| Publishing | `.github/workflows/release.yml` |

## Conventions

- Both clients behave the same: a change to one's sign-in or retries goes in the other, with its test.
- Never retry a call that isn't safe to repeat (a POST without an `Idempotency-Key`).
- The client secret goes only to the token endpoint: never in an error, a log or a header to the API.
- No registry tokens: publishing is trusted publishing from `release.yml`, approved by a person.
- The contract changes by adding; a breaking change is a major version of both packages.

## Don't edit

- `.github/workflows/security.yml` and `.github/scripts/`: managed by the platform.
