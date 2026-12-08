# Stage 6 · Document SiteTwin

## Judge quickstart

1. Open the live app and choose **Launch Live Demo**. [SiteTwin production](https://sitetwin.skfaizanuddin.dev)
2. Go to **Report Incident**, choose a sample fault, confirm the building, floor, and zone, then submit. The form shows triage progress while the backend processes the report.
3. Choose **View on Digital Twin**, open the incident, and inspect **Agent & MCP Trace**. Check the cited SOP version and section, work-order outcome, and assignment or hold reason.
4. To try onboarding, create a facility account, verify the email code, and add a zone in **Facility Setup** before reporting.

## Lifecycle index

| Stage | Use it to find |
| --- | --- |
| [1. Understand](01-understand.md) | Reporter, manager, and technician workflows and acceptance criteria |
| [2. Plan](02-plan.md) | Initial schema, service contracts, and triage policy |
| [3. Build](03-build.md) | Pull request history and the implemented architecture |
| [4. Test](04-test.md) | Offline scorecard, integration tests, and live eval command |
| [5. Review](05-review.md) | Codex review findings, fixes, and regression tests |
| [6. Document](06-document.md) | Judge walkthrough and documentation index |
| [7. Ship](07-ship.md) | Production URLs, runtime commands, and verification results |
| [8. Automate](08-automate.md) | CI, scheduled SLA sweep, and skill workflows |

## Service and contributor references

| Reference | Contents |
| --- | --- |
| [Root README](../README.md) | Product overview, judge quickstart, and local setup |
| [Web README](../apps/web/README.md) | PWA setup, server-side demo roles, proxy settings, and frontend checks |
| [API README](../services/api/README.md) | Migrations, seeding, provider configuration, account flows, and API operations |
| [MCP README](../services/mcp/README.md) | Standalone server setup, five tools, and protocol tests |
| [AGENTS.md](../AGENTS.md) | Contributor rules, workspace commands, and release requirements |
| [Codex evidence](../CODEX_EVIDENCE.md) | Model choices, screenshots, and proof by stage |
| [`$sitetwin-release-gate`](../.agents/skills/sitetwin-release-gate/SKILL.md) | Database, scorecard, frontend, and release verification |
| [`$sitetwin-sop-pack`](../.agents/skills/sitetwin-sop-pack/SKILL.md) | SOP provenance, versioning, reseeding, and retrieval checks |
