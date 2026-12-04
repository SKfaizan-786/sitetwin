# Stage 4 — Test SiteTwin

Run the commands below from the repository root. Use disposable data for PostgreSQL and test credentials for the API and MCP. The default suite uses a scripted PydanticAI model and deterministic local embeddings.

## 1. Unit and MCP contract tests

```sh
uv run pytest services/api/tests services/mcp/tests
uv run ruff check services packages
uv run ruff format --check services packages
pnpm --dir apps/web test
```

The initial SQLite run recorded 124 passes and one PostgreSQL-only skip, before the second PostgreSQL-only check was added. The focused SQLite rerun passed both the cache and balancing regressions. Ruff lint passed, Ruff format verified 53 files, and the web suite passed 47 tests across four files with `VITEST_MAX_WORKERS=1` after one test timed out on the initial run.

The Python suite exercises intake, authorization, branch policy, citation and part allowlists, MCP schemas, replay, assignment, projection, and SLA behavior. SQLite tests verify that exact equipment terms can outrank near-tied vectors, the two bounded caches hit and evict in LRU order, a new SOP version invalidates both caches, and cached hits still record a receipt for each incident and run. Dispatch tests verify two plumbers share consecutive jobs and that closed jobs release load. Assigned and acknowledged jobs count toward load. An escalation is recorded in `escalated_at` and continues to count while its order is active. Equal loads favor the technician who was assigned least recently, then the lowest technician ID.

## 2. PostgreSQL and pgvector integration

Set `DATABASE_URL` and `SITETWIN_TEST_POSTGRES_URL` to the same disposable PostgreSQL database with pgvector available. Set `EMBEDDING_PROVIDER=local` for repeatable tests. The Compose service is one way to start the database.

```sh
docker compose up -d postgres
uv run alembic -c services/api/alembic.ini upgrade head
uv run python -m sitetwin_api.ingest_sops
uv run pytest services/api/tests services/mcp/tests
```

The migrated and seeded PostgreSQL run passed all 126 Python tests. The PostgreSQL path uses cosine distance and English full-text ranking with reciprocal rank fusion. It verifies a keyword match beating a slightly closer embedding and two simultaneous jobs in different zones selecting distinct plumbers. The suite also checks typed MCP responses, concurrent assignment and escalation, acknowledgement, and persisted projection. Existing assignment receipts backfill technician assignment recency on upgrade.

## 3. Golden Fault evaluation

The [frozen dataset](../services/api/tests/evals/golden_cases.json) labels 12 core reports across the four trades and three guardrails. Each core case specifies its domain, priority, SOP citation ID, SOP version, and section. The offline eval submits fresh reports through HTTP to the API and standalone MCP service, then scores the persisted work orders and authenticated traces. The scripted model supplies structured proposals so the test exercises retrieval, policy, persistence, and dispatch independently of provider behavior. The injection case deliberately returns `SOP-FAKE-99` and an invented part. The persisted result must be `needs_review` with `ungrounded_citation`, no issued order, and no parts.

```sh
uv run pytest -q -s services/api/tests/test_golden_eval.py
```

The scorecard checks displayed citations against the same run and evidence revision's MCP retrieval receipt, SOP version, section anchor, and the source excerpt. It measures median core latency from persisted intake to issuance or saved review. It also checks at least one supported dispatch per trade against the location, roster, due time, part disposition, and committed MCP outcomes.

| Metric | Gate | Verified offline |
| --- | --- | --- |
| P1 recall | 4/4 | 4/4 (100%) |
| False P1 | At most 1/8 | 0/8 |
| Domain and priority accuracy | At least 10/12 | 12/12 |
| Expected SOP section and version | At least 10/12 | 12/12 |
| Citation grounding | 100% with zero fabricated or unverified citations | 12/12 (100%) |
| Negative and guardrail outcomes | 3/3 | 3/3 |
| Verified dispatch | At least one per trade | 4/4 trades |
| Median triage latency | At most 30 seconds across the 12 core cases | 0.940 s on SQLite and 1.498 s on PostgreSQL |

### Opt-in live scorecard

Start the API, worker, and standalone MCP server on a **disposable seeded stack**. Configure the API with `TRIAGE_PROVIDER=gemini` and `GEMINI_API_KEY`, or `TRIAGE_PROVIDER=openrouter` and `OPENROUTER_API_KEY`. Seed and run MCP with the same embedding configuration. Give the eval a resident or guard token and a manager token for the seeded demo facility via `SITETWIN_EVAL_REPORTER_TOKEN` and `SITETWIN_EVAL_MANAGER_TOKEN`. Set `REPORTS_PER_IP` to at least 15 for the disposable API.

Prepare a local photo directory using the 15 filenames and scene descriptions in the dataset. Use staged or synthetic evidence, including an unreadable JPEG fixture for G13. The four P1 cases exercise visually evident hazards without the immediate-danger override. The photo files stay outside version control. Live mode submits the photos to the configured API and model provider and persists test reports.

```sh
uv run python -m sitetwin_api.evals --live --api-url http://localhost:8000 --photos /path/to/staged-photos
```

The runner prints case-level citations, latency, and tool outcomes. It exits with code 1 for a failed scorecard and code 2 for an incomplete run. In G15, the strict scorecard expects the persisted `ungrounded_citation` outcome. A live model that ignores the spoofed citation can avoid unsafe dispatch without exercising that rejection path. The offline injection fixture explicitly exercises it.

The live-provider scorecard, phone acceptance checks, and browser-closed SLA demo remain release checks.
