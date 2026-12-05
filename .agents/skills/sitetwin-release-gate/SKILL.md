---
name: sitetwin-release-gate
description: Verify a SiteTwin change before a PR or release using migrated PostgreSQL, SQLite, the 15-case Golden Fault scorecard, frontend and lint checks, and staged diff inspection.
---

# Verify a SiteTwin PR or release

Read `AGENTS.md`, `docs/02-plan.md`, and `docs/04-test.md`. Run from the repository root using locked installs and disposable test data.

```sh
uv sync --all-packages --locked
pnpm install --frozen-lockfile
```

1. Run the full SQLite-backed suite with `SITETWIN_TEST_POSTGRES_URL` unset. Expect the PostgreSQL-only tests to skip. Require the 15-case Golden Fault scorecard to pass.

   ```sh
   uv run --locked pytest -s
   ```

2. Start disposable pgvector PostgreSQL (the Compose `postgres` service or equivalent). Set `DATABASE_URL` and `SITETWIN_TEST_POSTGRES_URL` to that database and `EMBEDDING_PROVIDER=local`. Apply migrations, verify the database is at all Alembic heads and matches the SQLAlchemy models, seed, and rerun pytest. Require the PostgreSQL-specific cases and the PostgreSQL-backed Golden Fault scorecard to run and pass.

   ```sh
   uv run --locked alembic -c services/api/alembic.ini upgrade head
   uv run --locked alembic -c services/api/alembic.ini current --check-heads
   uv run --locked alembic -c services/api/alembic.ini check
   uv run --locked python -m sitetwin_api.ingest_sops
   uv run --locked pytest -s
   ```

   Record both scorecards against `docs/04-test.md`, including P1 recall, false P1s, domain/priority, expected citation section and version, grounding, guardrails, dispatch coverage, and median latency.

3. Run static checks and the production build.

   ```sh
   uv run --locked ruff check services packages
   uv run --locked ruff format --check services packages
   pnpm --dir apps/web lint
   pnpm --dir apps/web typecheck
   pnpm --dir apps/web test
   pnpm --dir apps/web build
   ```

4. Inspect `git diff --cached --check`, `git diff --cached --name-status`, and `git diff --cached`. Open every staged proof image or other binary separately. Confirm zero real secrets, `.env` files, private photos, raw audio, precise GPS, personal identifiers, or unsanitized logs/screenshots per `AGENTS.md`. If staging is still pending, inspect the proposed changes and repeat on the staged set before committing.
5. For release, also run the opt-in live 15-case scorecard from `docs/04-test.md` on a disposable stack. Use a fresh phone report through the live API and MCP services and verify the phone acceptance checks and exactly one browser-closed SLA escalation per `docs/02-plan.md`. Record pass, fail, or blocked for each gate and link sanitized evidence in `CODEX_EVIDENCE.md`.
