# SiteTwin Codex evidence

Record one row per challenge stage. When the work is complete, capture the Codex conversation with the model and reasoning effort visible, then link the screenshot in the stage’s proof column. Add a PR or commit link when available.

| Date | Stage | Task | Codex Surface (CLI/App/Cloud/PR) | Model & Reasoning Effort | Why That Effort Was Chosen | Proof Link (PR/Commit/Screenshot) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-11-28 | Understand | Define the problem, product gaps, users, fault domains, scope, and measurable acceptance criteria. | App | `gpt-6.2-sol` · `xhigh` | The session used extra-high reasoning to verify competitor claims and translate the safety and demo requirements into measurable checks. | [Codex session screenshot](docs/evidence/01-understand-codex.png.png) · [Rendered brief](docs/evidence/01-understand.png) |
| 2026-11-28 | Plan | Specify service boundaries, PostgreSQL schema, five MCP contracts, branching, evaluation, milestones, and contributor rules. | App | `gpt-6.2-sol` · `xhigh` | Extra-high reasoning was used to reconcile tool types, persistent state, retries, and P1 safety rules with the Stage 1 acceptance criteria. | [Codex session screenshot](docs/evidence/02-plan-codex.png) · [Stage 2 plan](docs/02-plan.md) |
| 2026-11-28 | Build | Scaffold the repository with ignore rules, an environment template, and tracked directories. | App | `gpt-6.2-sol` · `low` | Low effort was chosen because the plan already fixed the folder structure and this deterministic setup required no architectural decisions. | [Codex session screenshot](docs/evidence/03-build-codex.png) · [Ignore rules](.gitignore) · [Environment template](.env.example) |
| — | Test | — | — | — | — | — |
| — | Review | — | — | — | — | — |
| — | Document | — | — | — | — | — |
| — | Ship | — | — | — | — | — |
| — | Automate | — | — | — | — | — |
