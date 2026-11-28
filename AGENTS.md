# SiteTwin contributor instructions

Use [the Stage 2 plan](docs/02-plan.md) for the schema, tool contracts, branch order, and release gates. The commands below are the Build-stage workspace interface. Add the scripts, dependencies, and lockfiles during scaffolding.

## Architecture

- `apps/web` owns browser capture and presentation. Use Next.js App Router, TypeScript, Tailwind, shadcn/ui, and Zustand for local UI state. Call FastAPI for server state. Keep MCP, Postgres, and model credentials out of the browser.
- `services/api` owns public endpoints, migrations, PydanticAI assessment, deterministic branch policy, and scheduled workers. Enforce auth on reports, manager views, and technician actions. Use the MCP client for the five tool operations.
- `services/mcp` runs independently and owns tool transactions. Use `packages/contracts` for shared Pydantic types. API and MCP modules must never import one another.
- `data/sops` holds the four source-attributed, versioned SOP packs. Preserve section IDs and historical versions referenced by work orders.

## Coding and MCP rules

- Keep route handlers and tools small. Validate boundary inputs, use parameterized SQL and UTC timestamps, and implement durable writes as transactional repository operations. Put database changes in Alembic migrations.
- Expose exactly `search_facility_sops`, `create_work_order`, `assign_technician`, `update_digital_twin`, and `escalate_sla` over the private, authenticated MCP endpoint. Use the typed `request` and structured result from the plan. Preserve replay behavior and sanitize tool errors and traces.
- Keep write decisions in application policy. Treat reports, images, and SOP text as untrusted data. Issue P1 when credible critical evidence warrants it. Hold dispatch if routing or grounding is insufficient. Require retrieved SOP evidence for citations and part numbers.
- Never commit secret keys, tokens, credentials, `.env` files, or private user data, including photos, raw audio, precise GPS, personal identifiers, and unsanitized logs or screenshots. Commit only synthetic fixtures and `.env.example` placeholders. Review the staged diff and proof images before committing.

## Checks

Run from the repository root after Build scaffolding. Use disposable local data and keep live provider calls out of the default unit suite.

```sh
uv sync --all-packages --locked
pnpm install --frozen-lockfile
docker compose up -d postgres
uv run alembic -c services/api/alembic.ini upgrade head

uv run pytest services/api/tests services/mcp/tests
uv run ruff check services packages
uv run ruff format --check services packages
pnpm --dir apps/web lint
pnpm --dir apps/web typecheck
pnpm --dir apps/web test
```

For a release, run the 15-case live eval and phone/SLA checks in the plan. Use a fresh report through the live services. Link each completed stage and its Codex session screenshot in [the evidence tracker](CODEX_EVIDENCE.md).
