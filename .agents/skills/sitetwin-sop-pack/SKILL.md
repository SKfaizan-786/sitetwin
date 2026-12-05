---
name: sitetwin-sop-pack
description: Add or version SiteTwin facility SOP Markdown packs, preserve existing citations, reseed pgvector, and verify retrieval and the 15-case Golden Fault scorecard.
---

# Maintain a SiteTwin SOP pack

1. Read `AGENTS.md`, the SOP and grounding sections of `docs/02-plan.md`, and a neighboring pack. Add the active Markdown file under `data/sops/` with a unique `SOP key`, a `Version`, a supported `Domain`, and a `Provenance` line citing the source and site approval status. Preserve a revised pack's filename, key, existing `SOP-*` IDs, and explicit `<a id="..."></a>` anchors. Put each anchor directly above `## SOP-TRADE-NN — Title`. New citations must be unique across packs and new anchors unique within the pack.
2. Write nonempty `- P1:`, `- P2:`, and `- P3:` rules for each procedure. Spell out critical evidence for immediate danger, urgent impact after immediate danger is ruled out, and routine conditions when stable and safe. Include `- Safety:`, `- Trade:`, `- Verification:`, and `- Common spares:`. Match `Trade` to `Domain`, keep each section within 2,000 characters, and require source support for any part number.
3. Bump `Version` when adding, removing, or changing procedures in an existing pack. Keep one active file per pack in the ingest root. On reseed, the database keeps old chunk IDs and contents available to prior work orders and deactivates old chunks for new searches. Preserve the prior source in Git and historical database rows. Use the same embedding provider and model for ingestion and MCP retrieval.
4. Run the SOP parse and history suite, PostgreSQL retrieval tests, and offline Golden Fault scorecard. Review expected versions in `services/api/tests/evals/golden_cases.json` and any hard-coded fixture expectations when you intentionally bump a covered version. Keep expected citation IDs, anchors, and thresholds tied to the case evidence.

Set `DATABASE_URL` and `SITETWIN_TEST_POSTGRES_URL` to the same disposable pgvector database, and `EMBEDDING_PROVIDER=local`. Run from the repository root.

```sh
uv run --locked alembic -c services/api/alembic.ini upgrade head
uv run --locked python -m sitetwin_api.ingest_sops
uv run --locked pytest -s services/api/tests/test_database_and_sops.py services/api/tests/test_golden_eval.py services/mcp/tests/test_operations.py services/mcp/tests/test_postgres.py
```

For a version bump, verify reseeding over the old version as well as a clean seed. Confirm a historical citation still resolves and retrieval selects the intended active version.
