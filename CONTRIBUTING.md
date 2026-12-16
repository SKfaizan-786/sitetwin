# Contributing to SiteTwin

Read the [code of conduct](CODE_OF_CONDUCT.md) and [architecture plan](docs/02-plan.md). Report security concerns [privately](SECURITY.md).

## Getting started

1. Open an issue describing the problem and expected behavior. For bugs, include steps using synthetic data.
2. Create a focused branch from main. Install uv, Node.js, pnpm and Docker. Follow the [workspace instructions](AGENTS.md) for locked installs and database migrations. Point all services at a disposable local database.
3. Add a regression test. Preserve facility boundaries, role checks, demo restrictions and the five private MCP tools. Use Alembic for schema changes.
4. Run the relevant checks from the repository root.

```sh
uv run pytest services/api/tests services/mcp/tests
uv run ruff check services packages
uv run ruff format --check services packages
pnpm --dir apps/web lint
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
pnpm --dir apps/web build
```

For database changes, exercise both SQLite and PostgreSQL. Keep live provider calls out of unit tests.

## Pull requests

Describe the change, checks and rollout impact. Include phone and desktop evidence for layout changes using synthetic fixtures. Review the staged diff and attachments for credentials, private logs, personal data and incident media.
