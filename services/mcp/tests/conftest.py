from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from fastmcp import FastMCP
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from sitetwin_contracts.decisions import (
    APPROVED_DECISION_EVENT,
    ApprovedWorkOrderDecision,
)
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import (
    AgentTrace,
    Base,
    SopChunk,
    Technician,
    WorkOrder,
    Zone,
)
from sitetwin_mcp.__main__ import ACK_DEFAULTS
from sitetwin_mcp.orders import OrderOperations
from sitetwin_mcp.retrieval import SopRetrieval
from sitetwin_mcp.server import build_server
from sitetwin_mcp.transactions import Transactions

NOW = datetime(2026, 11, 28, 6, 0, tzinfo=UTC)
BODY = (
    "## SOP-ELEC-01 — Smoke at a motor\n- Common spares: Verify relay EL-104 on site."
)
TOKEN = "test-only-placeholder"


@dataclass
class Facility:
    database_url: str
    engine: AsyncEngine
    transactions: Transactions
    orders: OrderOperations
    retrieval: SopRetrieval
    server: FastMCP
    zone_id: UUID
    order_id: UUID
    run_id: UUID
    technician_id: UUID
    chunk_id: UUID

    async def trace(self, decision: ApprovedWorkOrderDecision, **overrides) -> None:
        async with self.transactions.sessions.begin() as session:
            session.add(
                AgentTrace(
                    incident_id=self.order_id,
                    run_id=self.run_id,
                    event=APPROVED_DECISION_EVENT,
                    details=decision.model_dump(mode="json") | overrides,
                )
            )

    async def draft(self, **overrides) -> UUID:
        order_id = uuid4()
        fields = {
            "id": order_id,
            "zone_id": self.zone_id,
            "reporter_ref": "synthetic-test",
            "evidence_revision": 1,
            "evidence": {},
            "run_id": self.run_id,
            "run_lease_until": NOW + timedelta(days=3650),
            "reported_at": NOW - timedelta(minutes=10),
        }
        async with self.transactions.sessions.begin() as session:
            session.add(WorkOrder(**(fields | overrides)))
        return order_id

    async def issued(self, **overrides) -> UUID:
        fields = {
            "status": "open",
            "issued_at": NOW - timedelta(minutes=6),
            "domain": "electrical_motor",
            "priority": "P1",
            "ack_due_at": NOW,
            "dispatch_ready": True,
        }
        return await self.draft(**(fields | overrides))


@pytest.fixture
def approved() -> ApprovedWorkOrderDecision:
    return ApprovedWorkOrderDecision(
        evidence_revision=1,
        domain=None,
        priority="P1",
        sop_chunk_ids=[],
        parts=[],
        dispatch_ready=False,
        part_disposition="verify_on_site",
    )


@pytest.fixture
async def facility(tmp_path, monkeypatch):
    database_url = f"sqlite+aiosqlite:///{(tmp_path / 'facility.sqlite').as_posix()}"
    engine = create_async_engine(database_url)
    transactions = Transactions(engine)

    async def clock(_session):
        return NOW

    monkeypatch.setattr(transactions, "now", clock)
    embedder = Embedder("local", "token-hash-v1")
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with httpx.AsyncClient() as http:
            orders = OrderOperations(
                transactions,
                {
                    priority: timedelta(seconds=seconds)
                    for priority, seconds in ACK_DEFAULTS.items()
                },
            )
            retrieval = SopRetrieval(transactions, embedder, http)
            zone_id, run_id, technician_id, chunk_id = (
                uuid4(),
                uuid4(),
                UUID(int=4),
                UUID(int=1),
            )
            async with transactions.sessions.begin() as session:
                session.add(
                    Zone(
                        id=zone_id,
                        building_code="demo",
                        floor_code="G",
                        zone_code="pump",
                        label="Pump room",
                        svg_element_id="zone-pump",
                    )
                )
                for id_, trade, active, on_duty in [
                    (1, "plumbing", True, True),
                    (2, "electrical_motor", False, True),
                    (3, "electrical_motor", True, False),
                    (4, "electrical_motor", True, True),
                    (5, "electrical_motor", True, True),
                ]:
                    session.add(
                        Technician(
                            id=UUID(int=id_),
                            display_name=f"Demo technician {id_}",
                            trade=trade,
                            active=active,
                            on_duty=on_duty,
                        )
                    )
                vector = await embedder.embed(http, "smoke at a motor")
                for id_, version, domain, anchor, active, embedding in [
                    (1, "1.1.0", "electrical_motor", "smoke-at-motor", True, vector),
                    (2, "1.0.0", "electrical_motor", "smoke-at-motor", False, vector),
                    (3, "1.0.0", "plumbing", "flooding", True, vector),
                    (4, "1.1.0", "electrical_motor", "other", True, vector),
                    (
                        5,
                        "1.1.0",
                        "electrical_motor",
                        "opposite",
                        True,
                        [-x for x in vector],
                    ),
                ]:
                    session.add(
                        SopChunk(
                            id=UUID(int=id_),
                            sop_key=domain,
                            version=version,
                            domain=domain,
                            source_path=f"data/sops/{domain}.md",
                            section_anchor=anchor,
                            chunk_index=0,
                            body=BODY
                            if id_ == 1
                            else f"## SOP-TEST-0{id_} — Synthetic SOP",
                            embedding=embedding,
                            embedding_model=embedder.identity,
                            active=active,
                        )
                    )
            data = Facility(
                database_url,
                engine,
                transactions,
                orders,
                retrieval,
                build_server(orders, retrieval),
                zone_id,
                uuid4(),
                run_id,
                technician_id,
                chunk_id,
            )
            data.order_id = await data.draft()
            yield data
    finally:
        await engine.dispose()
