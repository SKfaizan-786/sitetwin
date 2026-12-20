# <img src="apps/web/public/sitetwin-logo.png" width="48" alt=""> SiteTwin

**Turn a phone photo into a repair order, cite the procedure and track the fix on a live floor plan.**

[![GitHub Actions CI](https://github.com/SKfaizan-786/sitetwin/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SKfaizan-786/sitetwin/actions/workflows/ci.yml)
[![Tests passing](https://img.shields.io/badge/tests-passing-28714c)](https://github.com/SKfaizan-786/sitetwin/actions/runs/50152267524)
[![0 security alerts at v1.0.1](https://img.shields.io/badge/security_alerts-0_at_v1.0.1-28714c)](https://github.com/SKfaizan-786/sitetwin/releases/tag/v1.0.1)
[![Android APK v1.0.1](https://img.shields.io/badge/Android_APK-v1.0.1-315746)](https://github.com/SKfaizan-786/sitetwin/releases/download/v1.0.1/SiteTwin.apk)
[![MIT License](https://img.shields.io/badge/license-MIT-426189)](LICENSE)

> **Judge links**<br>
> [Live app](https://sitetwin.skfaizanuddin.dev) · [Judge Quickstart](https://sitetwin.skfaizanuddin.dev/judges) · [5-min YouTube demo](https://youtu.be/lBnccTgyKSw)<br>
> [Signed Android APK v1.0.1](https://github.com/SKfaizan-786/sitetwin/releases/download/v1.0.1/SiteTwin.apk) · [CODEX_EVIDENCE.md](CODEX_EVIDENCE.md) · [AGENTS.md](AGENTS.md)

<p align="center">
  <a href="https://youtu.be/lBnccTgyKSw">
    <img src="docs/evidence/demo-video-thumbnail.png" width="680" alt="Watch the 5-minute SiteTwin walkthrough on YouTube">
  </a><br>
  <sub><a href="https://youtu.be/lBnccTgyKSw">▶ Watch the 5-minute SiteTwin walkthrough on YouTube (5:24)</a></sub>
</p>

| Digital Twin · [Inspect the MCP trace](apps/web/public/images/inspect%20trace.png) | Report Incident · Mobile |
| :---: | :---: |
| <img src="apps/web/public/images/Digital-Twin.png" width="625" alt="Demo Building floor plan, incident queue and recent MCP activity"> | <img src="docs/evidence/19-report-mobile.png" width="182" alt="Phone report with a sample electrical fault, location and submit button"> |

## 30-second quickstart

1. Open [Judge Quickstart](https://sitetwin.skfaizanuddin.dev/judges) and choose **Open Report Incident**. You’re the Facility Manager in Demo Building. No login required.
2. Under **Try a sample fault**, pick **HVAC**, check the zone and **Submit report**. Use samples only in this shared building.
3. Select **View on Digital Twin** → **Agent & MCP Trace**. Match the cited SOP section to the tool calls and dispatch result.

Switch **Demo role** in the sidebar or **Menu** on mobile.

| Role | Try it |
| --- | --- |
| **Resident** | Submit a fault and track it in **My Reports**. |
| **Guard** | Report a hazard on patrol and flag immediate danger. |
| **Technician** | Choose a trade, acknowledge a job and **Mark Repair Complete**. |
| **Facility Manager** | Review evidence, assign work, verify the repair and **Resolve**. |

## Problem & solution

A WhatsApp photo can get lost at shift change. Equipping every pump and AC unit with IoT sensors is costly.

SiteTwin turns the phone into a sensor. Vision reads the photo, Web Audio extracts a three-second sound signature locally, and optional GPS helps verify the zone.

## Architecture

```mermaid
flowchart TD
    Phone["Phone (PWA or Android APK)"] --> Web["Next.js"]
    Web --> API["FastAPI + PydanticAI"]
    API -->|Approved actions and search| MCP["Private FastMCP (5 tools)"]
    MCP <-->|Hybrid RRF and transactions| DB[("PostgreSQL • pgvector + tsvector")]
    API <-->|Reports and persisted state| DB
    Sweep["SLA sweep (worker + GitHub Actions)"] --> API
    API -->|SSE| Twin["Live 2D Digital Twin"]
    API -->|Notification worker| Mail["Resend alerts"]
```

## Tech stack

| Layer | Implementation |
| --- | --- |
| Frontend | Next.js App Router, React, TypeScript, Tailwind, Radix UI, Zustand, SVG |
| Backend | FastAPI, SQLAlchemy, Alembic, server-sent events (SSE) |
| AI agent | PydanticAI structured assessment with Gemini, OpenRouter or OpenAI |
| Database / RAG | PostgreSQL, pgvector cosine search and full-text ranking merged by reciprocal rank fusion (RRF) |
| MCP server | Standalone FastMCP, authenticated Streamable HTTP, shared Pydantic contracts |
| Deployment / mobile | Vercel, EC2, Docker Compose, Caddy, PWA and Android Trusted Web Activity |
| CI & automation | GitHub Actions, pytest, Ruff, Vitest, ESLint, TypeScript |

## Core features & guardrails

- **Dispatch requires evidence.** Contradictions or a missing approved standard operating procedure (SOP) trigger `needs_review`. Credible danger still raises P1, with dispatch held if routing or evidence is insufficient.
- **Update SOPs without code.** Version a pack in [data/sops](data/sops/), preserve section IDs and rerun ingestion. New reports can cite it immediately. Citations and part numbers require retrieved evidence.
- **Multi-tenant Facility Setup.** Manage towers, floors, zones, join codes and technician rosters per facility. Account settings support profile edits and management transfer. Role permissions allow Guard intake and manager-only **Resolve**.
- **Protect residents.** Raw audio stays on the phone. The worker automatically purges uploaded photos after 24 hours by default.

| What the manager sees | What happened |
| --- | --- |
| **Overdue** | An unresolved order passed its acknowledgment deadline. Acknowledging stops the clock. |
| **Escalated** | The worker, 15-minute sweep or manual sweep calls `escalate_sla` for a due, unacknowledged P1. The twin shows **Escalated** and Resend sends a branded manager alert when configured. |

## MCP tools

[FastMCP](services/mcp/src/sitetwin_mcp/server.py) takes one [typed request](packages/contracts/src/sitetwin_contracts/mcp.py) per call. In this pseudocode, `cmd` supplies `work_order_id` and a fresh `request_id` per write. Retries reuse both.

| Example call (abbreviated) | Effect |
| --- | --- |
| `search_facility_sops(request={incident_id: id, run_id: run, query: "cooling loss"})` | Return ranked, versioned excerpts and record what the run retrieved. |
| `create_work_order(request={...cmd, run_id: run})` | Issue the approved draft and set its acknowledgment deadline. |
| `assign_technician(request=cmd)` | Select an eligible on-duty technician by trade and workload. |
| `update_digital_twin(request=cmd)` | Recompute the zone from its active orders. |
| `escalate_sla(request=cmd)` | Recheck the P1 deadline and record escalation once. |

## Eight-stage Codex lifecycle

| Stage | Codex capability | Model and reasoning effort |
| --- | --- | --- |
| [01 Understand](docs/01-understand.md) | Research workflows and define acceptance criteria | GPT-6.2 Sol · Extra High |
| [02 Plan](docs/02-plan.md) | Design schemas, tool contracts and failure paths | GPT-6.2 Sol · Extra High |
| [03 Build](docs/03-build.md) | Edit across services and run integration checks | GPT-6.2 Sol · Low for scaffolding. Sol and GPT-6.2/6.3 Astra · Medium to High for integration |
| [04 Test](docs/04-test.md) | Exercise retrieval, race conditions and fault cases | GPT-6.2 Sol · High |
| [05 Review](docs/05-review.md) | Follow up on `@codex review` with regression tests | GPT-6.2 Sol / Astra · Medium to High for fixes |
| [06 Document](docs/06-document.md) | Check walkthroughs against code and proof | GPT-6.2 Sol · Medium, GPT-6.3 Astra · High for submission |
| [07 Ship](docs/07-ship.md) | Prepare containers and verify production smoke checks | GPT-6.2 Sol · Medium |
| [08 Automate](docs/08-automate.md) | Build workflows and reusable repo skills | GPT-6.2 Sol · Medium for CI, High for deployment recovery |

[Follow the sessions, PRs and screenshots](CODEX_EVIDENCE.md)

## Testing, evals & field validation

| Verified result | Reproduce from the repo root |
| --- | --- |
| [168 API/MCP tests passed](https://github.com/SKfaizan-786/sitetwin/actions/runs/50152267524/job/154652797829) with PostgreSQL | `uv run --locked pytest services/api/tests services/mcp/tests` |
| [120 web tests passed](https://github.com/SKfaizan-786/sitetwin/actions/runs/50152267524/job/154652798743) | `pnpm --dir apps/web test` |
| [15/15 offline Golden Fault cases](docs/04-test.md#3-golden-fault-evaluation) · 12 core, 3 guardrails | `uv run --locked pytest -q -s services/api/tests/test_golden_eval.py` |
| [0 open Dependabot and code-scanning alerts at v1.0.1](https://github.com/SKfaizan-786/sitetwin/releases/tag/v1.0.1) | Check GitHub Security with repository access. Run `pnpm audit` for npm dependencies. |

For all 168 tests, point `DATABASE_URL` and `SITETWIN_TEST_POSTGRES_URL` at the same **disposable**, migrated, seeded PostgreSQL database and set `EMBEDDING_PROVIDER=local`. The [live evaluation](docs/04-test.md#opt-in-live-scorecard) runs separately from the scripted offline model.

**Real-World User Testing** · Testers at **Faizan Mansion** submitted previously unseen smartphone photos through the reporting flow.

> "That's a great idea! What really stands out is the ability to upload audio alongside other data and then process it all together. It's a fantastic example of putting AI and automation to work in a meaningful way. Really well done!"

## Deployment & automation

[Vercel serves Next.js](docs/07-ship.md). AWS EC2 runs [Docker Compose](docker-compose.prod.yml) with Caddy HTTPS, FastAPI, private MCP and PostgreSQL/pgvector. Resend uses `mail.sitetwin.skfaizanuddin.dev`.

[CI](.github/workflows/ci.yml) checks both stacks. Relevant changes on `main` trigger the [`production-api` deployment](.github/workflows/deploy-ec2.yml). The worker polls every 15 seconds by default. A [15-minute GitHub Actions sweep](.github/workflows/sla-sweep.yml) also checks API health and can run manually.

## Repository structure

```text
apps/web/              PWA, capture, floor plan and role views
services/api/          Triage, workers, migrations and evals
services/mcp/          Private tools and transactions
packages/contracts/    Shared request and result models
packages/facility-db/  Database models, embeddings and search
data/sops/             Electrical, plumbing, HVAC and civil procedures
docs/                  Stage guides and evidence
.github/workflows/     CI, deployment and SLA sweep
```

## Run it yourself

<details>
<summary><strong>Local setup</strong> · Install, seed and start SiteTwin</summary>

Use Docker with Compose, Python 3.11+, uv, Node.js 22 and [pnpm 11.25.0](package.json). Run commands from the repository root.

1. Copy [.env.example](.env.example) to `.env`. Copy only its first, web-only block to `apps/web/.env.local`. Keep both files private.
2. Set `POSTGRES_PASSWORD` and independent random values for `MCP_AUTH_TOKEN` and `SESSION_SECRET`. Use at least 32 bytes for the session secret. Set `EMBEDDING_PROVIDER=local` and `EMAIL_PROVIDER=dry_run` for local setup.
3. For vision, set `TRIAGE_PROVIDER` to `gemini`, `openrouter` or `openai` and supply its key. Without a model, ordinary usable reports go to review.

```sh
uv sync --all-packages --locked
pnpm install --frozen-lockfile
docker compose up -d --wait postgres
uv run --locked alembic -c services/api/alembic.ini upgrade head
uv run --locked python -m sitetwin_api.ingest_sops --root data/sops
```

The last command seeds demo zones and technicians and ingests the full active SOP corpus. Repeat it after updating SOPs or changing embeddings.

Start each process in a separate terminal.

```sh
uv run --locked sitetwin-mcp --transport streamable-http
uv run --locked sitetwin-api serve
pnpm --dir apps/web dev
```

Open [localhost:3000](http://localhost:3000) and create a facility account. For the optional demo role switcher, map private tokens in the [API configuration](services/api/README.md#run-the-api-and-worker), enable `WEB_DEMO_ENABLED=true` and set the matching [web tokens and demo secret](apps/web/README.md). Restart the services.

</details>

<details>
<summary><strong>Configuration</strong> · All variables in .env.example</summary>

Keep credentials server-side. The first six rows belong in `apps/web/.env.local`. The rest belong in the root `.env`.

| Variable | Purpose | Required? |
| --- | --- | --- |
| `SITETWIN_API_URL` | Next.js proxy target, default `http://127.0.0.1:8000` | Optional |
| `WEB_DEMO_ENABLED` | Enable the shared demo role picker | Optional, defaults off |
| `WEB_DEMO_SESSION_SECRET` | Sign demo cookies with an independent secret of at least 32 characters | Required for demo |
| `WEB_DEMO_RESIDENT_TOKEN`, `WEB_DEMO_GUARD_TOKEN`, `WEB_DEMO_MANAGER_TOKEN`, `WEB_DEMO_TECHNICIAN_TOKEN` | Match API identities for enabled roles | Per demo role |
| `WEB_DEMO_TECHNICIAN_ELECTRICAL_TOKEN`, `WEB_DEMO_TECHNICIAN_PLUMBING_TOKEN`, `WEB_DEMO_TECHNICIAN_HVAC_TOKEN`, `WEB_DEMO_TECHNICIAN_CIVIL_TOKEN` | Map each trade to a seeded technician | Optional, for trade switching |
| `WEB_FORWARDED_ALLOW_IPS` | Trusted peers in front of Next.js | Optional |
| `POSTGRES_PASSWORD` | Local database password | Required for Compose |
| `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_DB`, `POSTGRES_USER` | Connection settings, default `localhost:5432` and `sitetwin` database/user | Optional |
| `DATABASE_URL` | Override the component settings with a PostgreSQL URL | Required without `POSTGRES_PASSWORD` |
| `API_HOST`, `API_PORT`, `WEB_ORIGIN` | API bind address and allowed web origins | Optional |
| `SESSION_SECRET` | Sign account sessions with at least 32 random bytes | Required |
| `API_AUTH_TOKENS` | JSON mapping of bearer tokens to roles and subjects | Required for demo and external scheduler identities |
| `API_FORWARDED_ALLOW_IPS` | Trusted proxy peers in front of FastAPI | Optional |
| `MCP_AUTH_TOKEN` | Shared private API-to-MCP bearer | Required for HTTP |
| `MCP_HOST`, `MCP_PORT`, `MCP_URL` | MCP bind settings and API client endpoint | Optional |
| `TRIAGE_PROVIDER`, `TRIAGE_MODEL` | Select multimodal provider and model | Optional, defaults to auto selection |
| `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY` | Credentials for selected providers | Required for hosted models |
| `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS` | Match ingestion and retrieval settings. Keep dimensions at 1536. | Optional |
| `UPLOAD_DIR`, `PHOTO_RETENTION_SECONDS` | Private photo storage and expiry (86400 seconds) | Optional |
| `REPORTS_PER_IP`, `REPORT_RATE_WINDOW_SECONDS` | Report rate limit and window | Optional |
| `SITE_LATITUDE`, `SITE_LONGITUDE`, `SITE_RADIUS_METERS` | Demo geofence. Set both coordinates together. | Optional |
| `SSE_POLL_SECONDS` | Live update polling interval | Optional |
| `SLA_P1_ACK_SECONDS`, `SLA_P2_ACK_SECONDS`, `SLA_P3_ACK_SECONDS` | Acknowledgment windows by priority | Optional |
| `SLA_POLL_SECONDS` | Worker interval. Zero disables periodic jobs, including photo cleanup. | Optional |
| `ENABLE_DEMO_SLA_SIMULATION` | Allow simulated breaches in Demo Building | Optional, disable in production |
| `REQUIRE_EMAIL_VERIFICATION` | Require a signup code | Optional, needs delivery when enabled |
| `EMAIL_PROVIDER`, `APP_BASE_URL` | Delivery mode and public web URL for links | Optional locally |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL` | Resend credentials and sender | Required for Resend |
| `SMTP_HOST`, `SMTP_FROM_EMAIL`, `SMTP_PORT` | SMTP server, sender and port | Host and sender required for SMTP, port defaults to 587 |
| `SMTP_USER`, `SMTP_PASSWORD` | SMTP authentication pair | Optional |

</details>

<details>
<summary><strong>Troubleshooting</strong> · Microphone, ports and missing settings</summary>

- **Microphone blocked?** Use HTTPS on a phone or localhost on the development machine. Allow microphone access in site permissions or submit without audio.
- **Database unavailable?** Check `docker compose ps` and `docker compose logs postgres`. If 5432 is taken, change `POSTGRES_PORT`, match any explicit `DATABASE_URL` and rerun `docker compose up -d --wait postgres`.
- **Startup fails or roles are missing?** Compare both environment files with [.env.example](.env.example). Check both service secrets, demo token mappings and the database password. Restart the processes, then check [API health](http://127.0.0.1:8000/health).

</details>

## Limitations & roadmap

- Reporting needs a connection. The PWA shows a reconnect page offline.
- The four SOP packs cover a limited set of faults. Expand coverage with reviewed, versioned procedures.
- The offline scorecard uses scripted assessments. [Live model and cross-device checks](docs/07-ship.md#remaining-release-checks) are separate release gates.

## License, credits & contact

[MIT](LICENSE) · SK Faizanuddin · [@SKfaizan-786](https://github.com/SKfaizan-786)<br>
[Brand & Logo Policy](TRADEMARKS.md)<br>
Built for the **GeeksforGeeks × OpenAI Build with Codex Challenge**. Thanks to the Next.js, FastAPI, PydanticAI, FastMCP, PostgreSQL and pgvector communities.
