# SiteTwin

[![CI](https://img.shields.io/github/actions/workflow/status/SKfaizan-786/sitetwin/ci.yml?branch=main&label=CI)](https://github.com/SKfaizan-786/sitetwin/actions/workflows/ci.yml) [![Live App](https://img.shields.io/badge/Live_App-SiteTwin-315746)](https://sitetwin.skfaizanuddin.dev) [![Release](https://img.shields.io/badge/Release-v1.0.0-blue)](https://github.com/SKfaizan-786/sitetwin/releases/tag/v1.0.0) [![License](https://img.shields.io/badge/License-MIT-green)](LICENSE)

SiteTwin is a facility operations copilot. It turns a phone report into a work order grounded in a facility’s standard operating procedures (SOPs), shows the incident on a live floor plan, and escalates overdue critical incidents.

[Open SiteTwin live](https://sitetwin.skfaizanuddin.dev) · [Download Android APK (v1.0.0)](https://github.com/SKfaizan-786/sitetwin/releases/download/v1.0.0/SiteTwin.apk) · [Judge overview](https://sitetwin.skfaizanuddin.dev/judges)

## 30-second judge quickstart

1. Select **Try the demo** to enter the shared Demo Building without creating an account.
2. Open **Report Incident**, choose a sample fault or capture a photo, confirm the zone, and select **Submit report**. Use synthetic evidence in the shared demo.
3. Open **View on Digital Twin** and select the incident. Inspect **Agent & MCP Trace** for the SOP citation, tool calls, and dispatch outcome.

To try manager onboarding, create a facility account, verify the six-digit email code, and add a building zone in **Facility Setup**.

## Architecture

```mermaid
flowchart LR
    Phone[Resident phone] --> Web[Next.js workspace]
    Web --> API[FastAPI]
    API --> Assessment[PydanticAI assessment]
    API --> MCP[Private MCP tools]
    MCP --> DB[(PostgreSQL + pgvector)]
    API --> DB
    API -->|Server-sent events| Web
```

1. **Phone PWA** captures a photo, an optional three-second acoustic profile, and optional GPS. The building, floor, and zone tag anchors the report.
2. **FastAPI and PydanticAI** assess evidence and apply dispatch policy. Critical reports can surface immediately, while insufficient evidence triggers a retake or manager review.
3. **Hybrid retrieval in PostgreSQL** combines pgvector cosine similarity with full-text search using reciprocal rank fusion (RRF). Versioned SOP evidence grounds citations and any suggested parts.
4. **Standalone FastMCP** exposes five authenticated tools for SOP search, work-order creation, technician assignment, twin updates, and SLA escalation.
5. **Live 2D SVG Digital Twin** streams persisted zone and work-order updates through SSE. The API worker sweeps overdue P1s with browsers closed, and GitHub Actions provides a scheduled backstop.

[Web README](apps/web/README.md) · [API README](services/api/README.md) · [MCP README](services/mcp/README.md)

## Eight-stage Codex lifecycle

| Stage | Deliverable |
| --- | --- |
| [1. Understand](docs/01-understand.md) | Facility workflows, fault domains, and acceptance criteria |
| [2. Plan](docs/02-plan.md) | Service boundaries, schema, tool contracts, and triage policy |
| [3. Build](docs/03-build.md) | Incremental implementation and pull request history |
| [4. Test](docs/04-test.md) | Database integration, guardrails, and Golden Fault scorecard |
| [5. Review](docs/05-review.md) | Codex review findings, fixes, and regression coverage |
| [6. Document](docs/06-document.md) | Judge walkthrough and repository documentation index |
| [7. Ship](docs/07-ship.md) | Production deployment, smoke results, and release checks |
| [8. Automate](docs/08-automate.md) | CI, scheduled SLA sweep, and reusable Codex skills |

[Codex evidence tracker](CODEX_EVIDENCE.md)

## Tests and evaluation

- **140+ Python test cases** across API and MCP, with PostgreSQL integration for migrations, pgvector, assignment, and SLA races. The PR #15 PostgreSQL run collected 140 tests and recorded 139 passes plus one failure that passed in isolation. [Ship results](docs/07-ship.md)
- **57 web tests** cover account onboarding, capture, live updates, and role-specific actions. [Web checks](apps/web/README.md#verify)
- **15/15 offline Golden Fault cases** on SQLite and migrated PostgreSQL with a scripted model. All 12 core reports matched domain, priority, and SOP section/version. All three guardrails passed, with zero false P1s. [Scorecard and live eval instructions](docs/04-test.md#3-golden-fault-evaluation)

## Run locally

Install Docker with Compose, uv, Node.js 22, and the pnpm version pinned in the root `package.json`. Copy `.env.example` to `.env` and its web settings to `apps/web/.env.local`. Configure the local database URL and password, independent API session and MCP secrets, and `EMBEDDING_PROVIDER=local`. Use the service READMEs to configure a triage provider or optional demo-role tokens. [API setup](services/api/README.md) · [Web setup](apps/web/README.md)

```sh
uv sync --all-packages --locked
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
uv run alembic -c services/api/alembic.ini upgrade head
uv run python -m sitetwin_api.ingest_sops --root data/sops
```

Start these three services in separate terminals from the repository root, then open [http://localhost:3000](http://localhost:3000).

```sh
uv run sitetwin-mcp --transport streamable-http
uv run sitetwin-api serve
pnpm --dir apps/web dev
```

See [AGENTS.md](AGENTS.md) for contributor rules and the full check list.
