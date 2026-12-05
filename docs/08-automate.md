# Stage 8 — Automate SiteTwin

## Continuous integration

[CI](../.github/workflows/ci.yml) runs on pushes to `main` and pull request activity across all base branches. A newer run for the same PR cancels its outdated run. Both jobs run on Ubuntu with locked dependencies.

| Job | Environment | Checks |
| --- | --- | --- |
| Backend & MCP | Python 3.11, uv, and a disposable `pgvector/pgvector:pg16` service | Apply Alembic migrations, seed the demo and SOPs with `EMBEDDING_PROVIDER=local`, run full pytest and print the PostgreSQL-backed offline 15-case Golden Fault scorecard, then run both Ruff checks. Some unit fixtures still use SQLite by design. |
| Frontend | Node.js 22 and the pnpm version in root `package.json` | Install with `--frozen-lockfile`, then run web lint, typecheck, tests, and the Next.js production build. |

The offline scorecard uses a scripted assessment model and real API and MCP HTTP paths. See the [Stage 4 test report](04-test.md) for the thresholds and the opt-in live release checks.

## Scheduled SLA sweep

[SLA sweep and health check](../.github/workflows/sla-sweep.yml) requests a run every 15 minutes and supports **Actions → SLA sweep and health check → Run workflow**. GitHub schedules the workflow from the default branch and may delay delivery. The API worker remains responsible for the configured `SLA_POLL_SECONDS` cadence. [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

When configured, the workflow makes `GET /health` and, after a successful response, sends an authenticated `POST /api/v1/sla/sweep`. The API sweeps due P1 orders through MCP `escalate_sla` and reconciles pending twin projections. Request failures or non-2xx responses fail the run. When either secret is missing, the workflow exits successfully with a notice and makes no requests.

### Configure after deployment

1. Add a dedicated random bearer token to the deployed API's `API_AUTH_TOKENS` JSON map. Use the token as the key and `{"role":"internal","subject":"github-sla-sweep"}` as its value. Keep the existing entries and deploy the updated API configuration.
2. Open the repository's **Settings → Secrets and variables → Actions → New repository secret** and add both values. [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)

   | Secret | Value |
   | --- | --- |
   | `SITETWIN_API_URL` | HTTPS base URL of the deployed FastAPI service, reachable from GitHub-hosted runners, for example `https://api.example.com`. |
   | `SITETWIN_SCHEDULER_TOKEN` | The dedicated `internal` bearer token configured on that API. |

3. Dispatch the workflow manually and confirm both steps report 2xx. Verify the browser-closed escalation with a fresh synthetic P1 on the release test stack. The workflow logs endpoint status only. Inspect the authenticated incident trace for proof of the MCP escalation.

## Repo Codex skills

- `$sitetwin-sop-pack` walks through pack provenance, versioning, stable citation and anchor IDs, severity rules, reseeding, and retrieval verification. [Skill](../.agents/skills/sitetwin-sop-pack/SKILL.md)
- `$sitetwin-release-gate` runs the SQLite and migrated PostgreSQL checks, scorecards, frontend build and tests, and staged diff inspection. It also covers the live release gates. [Skill](../.agents/skills/sitetwin-release-gate/SKILL.md)
