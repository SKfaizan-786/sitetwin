# Stage 3 · Build SiteTwin

SiteTwin shipped in increments from durable facility data to a live phone-to-work-order flow. The API owns orchestration, the independently running MCP server owns tool transactions, and the web app owns capture and presentation. [Stage 2 plan](02-plan.md)

| Pull request | What it added |
| --- | --- |
| [#3](https://github.com/SKfaizan-786/sitetwin/pull/3) | PostgreSQL with pgvector, Alembic migrations, four versioned SOP packs, and repeatable demo seeding. |
| [#4](https://github.com/SKfaizan-786/sitetwin/pull/4) | Standalone FastMCP over authenticated Streamable HTTP with five typed tools, transactional writes, and replay receipts. |
| [#5](https://github.com/SKfaizan-786/sitetwin/pull/5) | FastAPI intake, structured PydanticAI assessment, deterministic P1 and dispatch policy, SSE, and SLA and recovery workers. |
| [#6](https://github.com/SKfaizan-786/sitetwin/pull/6) | Installable Next.js PWA with camera capture, local acoustic features, optional GPS, a live 2D SVG twin, and an incident trace drawer. |
| [#7](https://github.com/SKfaizan-786/sitetwin/pull/7) | Operations and MCP trace tabs, live triage progress, floor filters, SLA markers, and a technician view. |
| [#8](https://github.com/SKfaizan-786/sitetwin/pull/8) | Multi-tenant accounts and workspaces, facility locations and rosters, tenant-scoped tools and streams, and Resend notifications. |
| [#9](https://github.com/SKfaizan-786/sitetwin/pull/9) | Self-serve facility onboarding, one-click demo entry, dynamic floor plans, and shared work-order links. |
| [#10](https://github.com/SKfaizan-786/sitetwin/pull/10) | Interactive landing page, judge quickstart, and split-screen sign-in and registration. |
| [#11](https://github.com/SKfaizan-786/sitetwin/pull/11) | Workspace navigation and layout, sample sensor inputs, roster setup, and technician queue and field notes. |
| [#12](https://github.com/SKfaizan-786/sitetwin/pull/12) | Hybrid pgvector and full-text search with reciprocal rank fusion, bounded retrieval caches, least-loaded dispatch, and the 15-case Golden Fault scorecard. |
| [#13](https://github.com/SKfaizan-786/sitetwin/pull/13) | Password recovery, configurable six-digit email verification, Resend and SMTP delivery, and landing refinements. |

The browser sends tagged evidence to FastAPI. PydanticAI proposes an assessment, and API policy decides whether to ask for a retake, hold for manager review, or issue a work order. MCP retrieves SOPs and commits approved tool outcomes. PostgreSQL records the order, citations, tool receipts, and zone projection. SSE reflects the resulting state in the twin. The API worker retries interrupted work and sweeps overdue P1s through MCP.

[Web setup](../apps/web/README.md) · [API setup](../services/api/README.md) · [MCP tool reference](../services/mcp/README.md) · [Build evidence](../CODEX_EVIDENCE.md)
