import asyncio
import json
from pathlib import Path

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.schema import CreateIndex, CreateTable

from sitetwin_api.embeddings import Embedder, configured_embedder
from sitetwin_api.ingest_sops import TECHNICIANS, ZONES, seed
from sitetwin_api.models import AgentTrace, Base, SopChunk, Technician, WorkOrder, Zone
from sitetwin_api.sops import load_sections

SOP_ROOT = Path(__file__).resolve().parents[3] / "data" / "sops"


def test_parse_packs_and_stable_citations():
    sections = load_sections(SOP_ROOT)
    assert len(sections) == 12
    assert len({section.citation_id for section in sections}) == 12
    assert len({section.id for section in sections}) == 12
    assert sections == load_sections(SOP_ROOT)
    assert {section.sop_key for section in sections} == {
        "electrical-motor",
        "plumbing",
        "hvac-ac",
        "civil-safety",
    }
    for section in sections:
        assert section.body.startswith(f"## {section.citation_id} — ")
        assert (SOP_ROOT.parent.parent / section.source_path).is_file()
        assert all(f"- {priority}:" in section.body for priority in ("P1", "P2", "P3"))


@pytest.mark.parametrize(
    ("original", "replacement", "error"),
    [
        ("SOP-ELEC-02", "SOP-ELEC-01", "Duplicate citation"),
        (
            'id="pump-will-not-start"',
            'id="smoke-at-motor"',
            "Duplicate citation or anchor",
        ),
        ("- P2:", "- Urgent:", "invalid or oversized procedure"),
    ],
)
def test_reject_invalid_pack(tmp_path, original, replacement, error):
    source = (SOP_ROOT / "electrical-motor.md").read_text(encoding="utf-8")
    (tmp_path / "test.md").write_text(
        source.replace(original, replacement, 1), encoding="utf-8"
    )
    with pytest.raises(ValueError, match=error):
        load_sections(tmp_path)


def test_postgresql_model_constraints():
    assert set(Base.metadata.tables) == {
        "sop_chunks",
        "zones",
        "technicians",
        "work_orders",
        "agent_traces",
        "facilities",
        "users",
        "pending_signups",
        "email_notifications",
    }
    dialect = postgresql.dialect()
    sop_ddl = str(CreateTable(SopChunk.__table__).compile(dialect=dialect))
    assert "VECTOR(1536) NOT NULL" in sop_ddl
    assert (
        "UNIQUE (facility_id, sop_key, version, section_anchor, chunk_index)" in sop_ddl
    )
    zone_ddl = str(CreateTable(Zone.__table__).compile(dialect=dialect))
    assert "UNIQUE (facility_id, building_code, floor_code, zone_code)" in zone_ddl
    assert "UNIQUE (facility_id, building_code, floor_code, svg_element_id)" in zone_ddl
    work_ddl = str(CreateTable(WorkOrder.__table__).compile(dialect=dialect))
    assert (
        "FOREIGN KEY(facility_id, zone_id) REFERENCES zones (facility_id, id)"
        in work_ddl
    )
    assert (
        "FOREIGN KEY(facility_id, technician_id) REFERENCES technicians (facility_id, id)"
        in work_ddl
    )
    assert (
        "issued_at IS NULL OR (priority IS NOT NULL AND ack_due_at IS NOT NULL)"
        in work_ddl
    )
    trace_ddl = str(CreateTable(AgentTrace.__table__).compile(dialect=dialect))
    assert "GENERATED ALWAYS AS IDENTITY" in trace_ddl
    indexes = {
        index.name: str(CreateIndex(index).compile(dialect=dialect))
        for model in (WorkOrder, AgentTrace)
        for index in model.__table__.indexes
    }
    assert "priority = 'P1'" in indexes["ix_work_order_due_p1"]
    assert "CREATE UNIQUE INDEX" in indexes["uq_trace_idempotency"]
    assert "WHERE idempotency_key IS NOT NULL" in indexes["uq_trace_idempotency"]


def test_seed_replay_and_version_history(tmp_path):
    async def exercise():
        engine = create_async_engine("sqlite+aiosqlite://")
        tables = [
            Base.metadata.tables["facilities"],
            Zone.__table__,
            Technician.__table__,
            SopChunk.__table__,
        ]
        local = Embedder("local", "token-hash-v1")
        try:
            async with engine.begin() as connection:
                await connection.run_sync(
                    lambda conn: Base.metadata.create_all(conn, tables=tables)
                )
            assert await seed(engine, SOP_ROOT, local) == 12
            async with engine.begin() as connection:
                await connection.execute(
                    Zone.__table__.update().values(view_state="urgent")
                )
                await connection.execute(
                    Technician.__table__.update().values(on_duty=False)
                )
                first_chunks = (
                    await connection.execute(select(SopChunk.id, SopChunk.created_at))
                ).all()
            assert await seed(engine, SOP_ROOT, local) == 12
            async with engine.connect() as connection:
                assert (
                    await connection.execute(select(SopChunk.id, SopChunk.created_at))
                ).all() == first_chunks
                assert await connection.scalar(
                    select(func.count()).select_from(Zone)
                ) == len(ZONES)
                assert await connection.scalar(
                    select(func.count()).select_from(Technician)
                ) == len(TECHNICIANS)
                assert set(await connection.scalars(select(Zone.view_state))) == {
                    "urgent"
                }
                assert set(await connection.scalars(select(Technician.on_duty))) == {
                    False
                }

            for path in SOP_ROOT.glob("*.md"):
                source = path.read_text(encoding="utf-8")
                if path.name == "hvac-ac.md":
                    source = source.replace("Version: `1.0.0`", "Version: `1.1.0`")
                (tmp_path / path.name).write_text(source, encoding="utf-8")
            assert await seed(engine, tmp_path, local) == 12
            async with engine.connect() as connection:
                assert (
                    await connection.scalar(select(func.count()).select_from(SopChunk))
                    == 15
                )
                assert (
                    await connection.scalar(
                        select(func.count())
                        .select_from(SopChunk)
                        .where(SopChunk.active)
                    )
                    == 12
                )
                assert (
                    await connection.scalar(
                        select(func.count())
                        .select_from(SopChunk)
                        .where(
                            SopChunk.domain == "hvac_ac",
                            SopChunk.version == "1.0.0",
                            ~SopChunk.active,
                        )
                    )
                    == 3
                )
        finally:
            await engine.dispose()

    asyncio.run(exercise())


def test_offline_embedding_is_reproducible(monkeypatch):
    for key in (
        "GEMINI_API_KEY",
        "OPENROUTER_API_KEY",
        "OPENAI_API_KEY",
        "EMBEDDING_DIMENSIONS",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("EMBEDDING_PROVIDER", "auto")
    embedder = configured_embedder()
    assert embedder.identity == "local:token-hash-v1"
    first = asyncio.run(embedder.embed(None, "Pump room motor"))
    second = asyncio.run(embedder.embed(None, "Pump room motor"))
    assert first == second
    assert len(first) == 1536
    assert sum(value**2 for value in first) == pytest.approx(1)


@pytest.mark.parametrize(
    ("provider", "host"),
    [
        ("gemini", "generativelanguage.googleapis.com"),
        ("openrouter", "openrouter.ai"),
        ("openai", "api.openai.com"),
    ],
)
def test_remote_embedding_request(provider, host):
    def handler(request):
        assert request.url.host == host
        payload = json.loads(request.content)
        values = [1.0] * 1536
        if provider == "gemini":
            assert payload["outputDimensionality"] == 1536
            assert request.headers["x-goog-api-key"] == "test-placeholder"
            return httpx.Response(200, json={"embedding": {"values": values}})
        assert payload["dimensions"] == 1536
        assert payload["model"] == "test-model"
        assert request.headers["Authorization"] == "Bearer test-placeholder"
        return httpx.Response(200, json={"data": [{"embedding": values}]})

    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await Embedder(provider, "test-model", "test-placeholder").embed(
                client, "Pump"
            )

    result = asyncio.run(exercise())
    assert len(result) == 1536
    assert sum(value**2 for value in result) == pytest.approx(1)
