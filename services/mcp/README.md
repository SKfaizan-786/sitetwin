# SiteTwin MCP server

Create a local `.env` from `.env.example` and set `POSTGRES_PASSWORD` and `MCP_AUTH_TOKEN`. Use the same embedding configuration for ingestion and search. From the repository root, prepare the database and start the server.

```sh
uv sync --all-packages --locked
docker compose up -d --wait postgres
uv run alembic -c services/api/alembic.ini upgrade head
uv run python services/api/scripts/seed.py --root data/sops
uv run --locked sitetwin-mcp --transport streamable-http
```

The API connects to `http://127.0.0.1:8001/mcp` with `Authorization: Bearer <MCP_AUTH_TOKEN>`. For legacy SSE clients, start with `--transport sse` and connect at `/sse` with the same bearer header. Set `MCP_HOST` and `MCP_PORT` to override the loopback address and port.

## Codex CLI over stdio

Use the absolute checkout path so Codex can launch the process from any working directory. The subprocess reads the checkout’s local database and embedding settings.

```sh
codex mcp add sitetwin -- uv --directory "/absolute/path/to/sitetwin" run --locked sitetwin-mcp --transport stdio
codex mcp list
```

## Tool contracts

The [Stage 2 contracts](../../docs/02-plan.md#fastmcp-contracts) define the `request` envelope, structured results, UUIDs, and state values. A search requires an incident with an active run lease. The stored excerpt contains its exact `SOP-*` heading. The API records an `ApprovedWorkOrderDecision` in a `decision.approved` trace for the incident and run before calling `create_work_order`. Write retries with the same tool and request ID replay the saved result. Use a fresh request ID to reevaluate a prior SLA or projection result.

```sh
uv run pytest services/mcp/tests
```

Set `SITETWIN_TEST_POSTGRES_URL` to a `postgresql+asyncpg://` URL for a **disposable, migrated, seeded** database to include the pgvector and row-lock integration test. The default suite uses SQLite and deterministic embeddings.
