import asyncio
import os
from datetime import timedelta
from uuid import uuid4

import httpx
import pytest
from fastmcp import Client
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import create_async_engine
from test_protocol import call, command

from sitetwin_contracts.decisions import (
    APPROVED_DECISION_EVENT,
    SLA_ESCALATED_EVENT,
    ApprovedWorkOrderDecision,
)
from sitetwin_contracts.mcp import AssignTechnicianIn, EscalateSlaIn
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import (
    AgentTrace,
    Facility,
    SopChunk,
    Technician,
    WorkOrder,
    Zone,
)
from sitetwin_facility_db.sop_search import candidate_chunks, ranked_chunks
from sitetwin_mcp.__main__ import ACK_DEFAULTS
from sitetwin_mcp.orders import OrderOperations
from sitetwin_mcp.retrieval import SopRetrieval
from sitetwin_mcp.server import build_server
from sitetwin_mcp.transactions import Transactions


async def test_postgres_hybrid_keyword_and_cross_zone_dispatch():
    database_url = os.getenv("SITETWIN_TEST_POSTGRES_URL")
    if not database_url:
        pytest.skip("SITETWIN_TEST_POSTGRES_URL is unset")

    engine = create_async_engine(database_url)
    transactions = Transactions(engine)
    orders = OrderOperations(transactions, {})
    facility_id, equipment_hit = uuid4(), uuid4()
    technician_ids = [uuid4(), uuid4()]
    incidents = [uuid4(), uuid4()]
    vector = [1.0] + [0.0] * 1535
    near = [1.0, 0.01] + [0.0] * 1534
    try:
        async with transactions.sessions.begin() as session:
            session.add(
                Facility(
                    id=facility_id,
                    slug=str(facility_id),
                    name="Synthetic site",
                    address_label="Synthetic site",
                )
            )
            await session.flush()
            for chunk_id, anchor, body, embedding in (
                (uuid4(), "sink-drip", "Slow water loss at a sink fitting", vector),
                (equipment_hit, "pump-controller", "XZ440 pump controller", near),
            ):
                session.add(
                    SopChunk(
                        id=chunk_id,
                        facility_id=facility_id,
                        sop_key="test-plumbing",
                        domain="plumbing",
                        version="1.0.0",
                        source_path="test.md",
                        section_anchor=anchor,
                        chunk_index=0,
                        body=body,
                        embedding=embedding,
                        embedding_model="local:token-hash-v1",
                    )
                )
            for tech_id in technician_ids:
                session.add(
                    Technician(
                        id=tech_id,
                        facility_id=facility_id,
                        trade="plumbing",
                        display_name="Synthetic plumber",
                    )
                )
            now = await transactions.now(session)
            for incident in incidents:
                zone = Zone(
                    id=uuid4(),
                    facility_id=facility_id,
                    label="Synthetic zone",
                    building_code="demo",
                    floor_code="G",
                    zone_code=str(incident),
                    svg_element_id=str(incident),
                )
                session.add(zone)
                await session.flush()
                session.add(
                    WorkOrder(
                        id=incident,
                        zone_id=zone.id,
                        facility_id=facility_id,
                        domain="plumbing",
                        priority="P2",
                        status="open",
                        dispatch_ready=True,
                        evidence={},
                        reporter_ref="synthetic",
                        reported_at=now,
                        issued_at=now,
                        ack_due_at=now + timedelta(minutes=30),
                    )
                )
            await session.flush()
            hits = await ranked_chunks(
                session,
                candidate_chunks(facility_id, "plumbing").where(
                    SopChunk.facility_id == facility_id,
                ),
                "XZ440",
                vector,
                2,
                postgres=True,
            )
            assert hits[0][0].id == equipment_hit
            assert hits[0][1] > hits[1][1]

        assignments = await asyncio.gather(
            *(
                orders.assign(
                    AssignTechnicianIn(work_order_id=incident, request_id=uuid4())
                )
                for incident in incidents
            )
        )
        assert {result.technician_id for result in assignments} == set(technician_ids)
        assert all(result.outcome == "assigned" for result in assignments)
    finally:
        await engine.dispose()


async def test_postgres_pgvector_and_write_races():
    database_url = os.getenv("SITETWIN_TEST_POSTGRES_URL")
    if not database_url:
        pytest.skip("SITETWIN_TEST_POSTGRES_URL is unset")

    engine = create_async_engine(database_url)
    try:
        transactions = Transactions(engine)
        assert transactions.postgres
        orders = OrderOperations(
            transactions,
            {
                priority: timedelta(seconds=seconds)
                for priority, seconds in ACK_DEFAULTS.items()
            },
        )
        async with transactions.sessions.begin() as session:
            now = await transactions.now(session)
            seed_chunk = (
                await session.scalars(
                    select(SopChunk).where(
                        SopChunk.active.is_(True),
                        SopChunk.section_anchor == "smoke-at-motor",
                    )
                )
            ).one()
            expected_chunk_id, query = seed_chunk.id, seed_chunk.body
            zone_id = uuid4()
            session.add(
                Zone(
                    id=zone_id,
                    building_code="pr4-check",
                    floor_code="G",
                    zone_code=str(zone_id),
                    label="Synthetic test room",
                    svg_element_id=str(zone_id),
                )
            )
            await session.flush()
            order_id, run_id, acknowledged = uuid4(), uuid4(), uuid4()
            draft = {
                "zone_id": zone_id,
                "reporter_ref": "synthetic-test",
                "evidence": {},
                "reported_at": now - timedelta(minutes=10),
            }
            session.add_all(
                [
                    WorkOrder(
                        id=order_id,
                        run_id=run_id,
                        run_lease_until=now + timedelta(minutes=2),
                        **draft,
                    ),
                    WorkOrder(
                        id=acknowledged,
                        status="acknowledged",
                        priority="P1",
                        issued_at=now,
                        ack_due_at=now,
                        acknowledged_at=now,
                        **draft,
                    ),
                ]
            )

        async with httpx.AsyncClient() as http:
            retrieval = SopRetrieval(
                transactions, Embedder("local", "token-hash-v1"), http
            )
            async with Client(build_server(orders, retrieval)) as client:
                result = await call(
                    client,
                    "search_facility_sops",
                    {
                        "incident_id": str(order_id),
                        "run_id": str(run_id),
                        "query": query,
                        "domain": "electrical_motor",
                        "limit": 3,
                    },
                )
                first = result.hits[0]
                assert first.chunk_id == expected_chunk_id
                assert first.excerpt == query and first.excerpt.startswith(
                    "## SOP-ELEC-01"
                )
                assert first.cosine_distance == pytest.approx(0, abs=0.00001)
                assert len(result.hits) == 3
                assert all(hit.domain == "electrical_motor" for hit in result.hits)
                assert [hit.cosine_distance for hit in result.hits] == sorted(
                    hit.cosine_distance for hit in result.hits
                )

                decision = ApprovedWorkOrderDecision(
                    evidence_revision=0,
                    domain="electrical_motor",
                    priority="P1",
                    sop_chunk_ids=[first.chunk_id],
                    parts=[],
                    dispatch_ready=True,
                    part_disposition="verify_on_site",
                )
                async with transactions.sessions.begin() as session:
                    session.add(
                        AgentTrace(
                            incident_id=order_id,
                            run_id=run_id,
                            event=APPROVED_DECISION_EVENT,
                            details=decision.model_dump(mode="json"),
                        )
                    )
                issued = await call(
                    client, "create_work_order", command(order_id, run_id=str(run_id))
                )
                assert issued.ack_due_at == now - timedelta(minutes=5)

                assignment = await asyncio.gather(
                    *(
                        orders.assign(
                            AssignTechnicianIn(
                                work_order_id=order_id, request_id=uuid4()
                            )
                        )
                        for _ in range(2)
                    )
                )
                assert {result.outcome for result in assignment} == {
                    "assigned",
                    "already_assigned",
                }
                assert assignment[0].technician_id == assignment[1].technician_id

                escalation = EscalateSlaIn(work_order_id=order_id, request_id=uuid4())
                results = await asyncio.gather(
                    orders.escalate(escalation),
                    orders.escalate(escalation),
                    orders.escalate(
                        escalation.model_copy(update={"request_id": uuid4()})
                    ),
                )
                assert results[0] == results[1]
                assert {result.outcome for result in results} == {
                    "escalated",
                    "already_escalated",
                }
                assert len({result.escalated_at for result in results}) == 1
                skip = await call(client, "escalate_sla", command(acknowledged))
                assert skip.outcome == "acknowledged" and skip.escalated_at is None
                zone = await call(client, "update_digital_twin", command(order_id))
                assert (zone.state, zone.changed) == ("escalated", True)

        async with transactions.sessions() as session:
            events = list(
                await session.scalars(
                    select(AgentTrace.incident_id).where(
                        AgentTrace.incident_id.in_([order_id, acknowledged]),
                        AgentTrace.event == SLA_ESCALATED_EVENT,
                    )
                )
            )
            assert events == [order_id]
            assert (
                await session.scalar(
                    select(func.count())
                    .select_from(AgentTrace)
                    .where(
                        AgentTrace.incident_id == order_id,
                        AgentTrace.event == "tool.escalate_sla",
                    )
                )
            ) == 2
            projection = await session.get(Zone, zone_id)
            assert projection.active_incident_ids == sorted(
                map(str, [order_id, acknowledged])
            )
    finally:
        await engine.dispose()
