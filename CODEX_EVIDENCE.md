# SiteTwin Codex evidence

Record one row per challenge stage. When the work is complete, capture the Codex conversation with the model and reasoning effort visible, then link the screenshot in the stage’s proof column. Add a PR or commit link when available.

| Date | Stage | Task | Codex Surface (CLI/App/Cloud/PR) | Model & Reasoning Effort | Why That Effort Was Chosen | Proof Link (PR/Commit/Screenshot) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-28 | Understand | Define the problem, product gaps, users, fault domains, scope, and measurable acceptance criteria. | App | `gpt-6.2-sol` · `xhigh` | The session used extra-high reasoning to verify competitor claims and translate the safety and demo requirements into measurable checks. | [Codex session screenshot](docs/evidence/01-understand-codex.png.png) · [Rendered brief](docs/evidence/01-understand.png) |
| 2026-11-28 | Plan | Specify service boundaries, PostgreSQL schema, five MCP contracts, branching, evaluation, milestones, and contributor rules. | App | `gpt-6.2-sol` · `xhigh` | Extra-high reasoning was used to reconcile tool types, persistent state, retries, and P1 safety rules with the Stage 1 acceptance criteria. | [Codex session screenshot](docs/evidence/02-plan-codex.png) · [Stage 2 plan](docs/02-plan.md) |
| 2026-11-28 | Build | Scaffold the repository with ignore rules, an environment template, and tracked directories. | App | `gpt-6.2-sol` · `low` | Low effort was chosen because the plan already fixed the folder structure and this deterministic setup required no architectural decisions. | [Codex session screenshot](docs/evidence/03-build-codex.png) · [Ignore rules](.gitignore) · [Environment template](.env.example) |
| 2026-11-28 | Build · PR #3 | Add PostgreSQL/pgvector, the initial migration, SOP packs, repeatable ingestion, and tests. | App | `gpt-6.2-sol` · `medium` | Medium effort was chosen to reconcile PostgreSQL constraints with the plan, preserve citation history across reseeds, and verify provider and offline behavior. | [Codex session screenshot](docs/evidence/03-build-codex-pr3.png) · [Initial migration](services/api/migrations/versions/0001_facility_schema.py) · [Tests](services/api/tests/test_database_and_sops.py) |
| 2026-11-28 | Build · PR #4 | Build the standalone FastMCP server and verify all five tool contracts. | App | `GPT-6.2 Sol - High` | High effort was chosen to verify the wire schemas, preserve citation grounding across retries, and check that concurrent SLA calls produce one escalation. | [Codex session screenshot](docs/evidence/04-build-codex-pr4.png) · [MCP setup](services/mcp/README.md) · [Protocol tests](services/mcp/tests/test_protocol.py) |
| — | Test | — | — | — | — | — |
| — | Review | — | — | — | — | — |
| — | Document | — | — | — | — | — |
| — | Ship | — | — | — | — | — |
| — | Automate | — | — | — | — | — |
