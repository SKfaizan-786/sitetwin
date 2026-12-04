import asyncio
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from conftest import NOW
from fastmcp import Client
from sqlalchemy import func, select, text, update
from test_protocol import call, command, error, search

from sitetwin_contracts.decisions import (
    RETRIEVAL_EVENT,
    SLA_ESCALATED_EVENT,
    ApprovedPart,
)
from sitetwin_contracts.mcp import (
    AssignTechnicianIn,
    EscalateSlaIn,
    SearchFacilitySopsIn,
    UpdateDigitalTwinIn,
)
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import (
    AgentTrace,
    Facility,
    SopChunk,
    Technician,
    WorkOrder,
    Zone,
)
from sitetwin_facility_db.sop_search import cosine_distance
from sitetwin_mcp import retrieval


def test_cosine_similarity():
    assert cosine_distance([2, 0], [1, 0]) == pytest.approx(0)
    assert cosine_distance([2, 0], [0, 3]) == pytest.approx(1)
    assert cosine_distance([2, 0], [-1, 0]) == pytest.approx(2)


async def test_hybrid_exact_equipment_match_and_corpus_cache(facility, monkeypatch):
    exact, other, replacement = UUID(int=4), facility.chunk_id, uuid4()
    query_vector = [1.0] + [0.0] * 1535
    near_vector = [1.0, 0.01] + [0.0] * 1534
    body = "## SOP-ELEC-09 — VFD XZ440 control panel"
    async with facility.transactions.sessions.begin() as session:
        (await session.get(SopChunk, other)).embedding = query_vector
        chunk = await session.get(SopChunk, exact)
        chunk.embedding, chunk.body = near_vector, body

    calls = {"embed": 0, "rank": 0}
    rank = retrieval.ranked_chunks

    async def fake_embedding(*_args):
        calls["embed"] += 1
        return query_vector

    async def counted_rank(*args, **kwargs):
        calls["rank"] += 1
        return await rank(*args, **kwargs)

    monkeypatch.setattr(Embedder, "embed", fake_embedding)
    monkeypatch.setattr(retrieval, "ranked_chunks", counted_rank)
    request = SearchFacilitySopsIn(
        incident_id=facility.order_id,
        run_id=facility.run_id,
        query="VFD XZ440",
        domain="electrical_motor",
        limit=1,
    )
    first = await facility.retrieval.search(request)
    assert first.hits[0].chunk_id == exact
    assert first.hits[0].cosine_distance > 0
    second_order = await facility.draft()
    second = await facility.retrieval.search(
        request.model_copy(update={"incident_id": second_order, "limit": 2})
    )
    assert [hit.chunk_id for hit in second.hits] == [exact, other]
    assert calls == {"embed": 1, "rank": 1}

    async with facility.transactions.sessions.begin() as session:
        old = await session.get(SopChunk, exact)
        old.active = False
        session.add(
            SopChunk(
                id=replacement,
                version="2.0.0",
                domain=old.domain,
                sop_key=old.sop_key,
                source_path=old.source_path,
                section_anchor=old.section_anchor,
                chunk_index=0,
                body=body,
                embedding=near_vector,
                embedding_model=old.embedding_model,
            )
        )
        refs = await session.scalar(
            select(AgentTrace.details).where(
                AgentTrace.event == RETRIEVAL_EVENT,
                AgentTrace.incident_id == second_order,
            )
        )
        assert refs["chunk_ids"] == [str(exact), str(other)]
    assert (await facility.retrieval.search(request)).hits[0].chunk_id == replacement
    assert calls == {"embed": 2, "rank": 2}

    monkeypatch.setattr(retrieval, "CACHE_SIZE", 2)
    facility.retrieval.embeddings.clear()
    facility.retrieval.results.clear()
    for term in ("XZ440", "pump", "XZ440", "relay", "XZ440", "pump"):
        await facility.retrieval.search(request.model_copy(update={"query": term}))
    assert calls == {"embed": 6, "rank": 6}


async def test_plumbing_jobs_balance_by_active_load_and_assignment_recency(
    facility, monkeypatch
):
    second = UUID(int=6)
    async with facility.transactions.sessions.begin() as session:
        session.add(
            Technician(id=second, trade="plumbing", display_name="Second plumber")
        )
    times = iter(NOW + timedelta(seconds=offset) for offset in range(7))

    async def clock(_session):
        return next(times)

    monkeypatch.setattr(facility.transactions, "now", clock)
    assignees = []
    for index in range(7):
        incident = await facility.issued(domain="plumbing")
        result = await facility.orders.assign(
            AssignTechnicianIn(
                work_order_id=incident,
                request_id=uuid4(),
            )
        )
        assert result.outcome == "assigned"
        assignees.append(result.technician_id)
        async with facility.transactions.sessions.begin() as session:
            order = await session.get(WorkOrder, incident)
            if index == 0:
                order.escalated_at = NOW  # Escalation is a timestamp, not a status.
            if index == 1:
                order.status = "acknowledged"
            if index in (3, 5):
                order.status = "resolved"
    first = UUID(int=1)
    assert assignees == [first, second, first, second, second, first, second]


@pytest.mark.parametrize(
    "overrides",
    [
        {"priority": "critical"},
        {"domain": "electrical"},
        {"dispatch_ready": "true"},
    ],
)
async def test_rejects_invalid_approved_decision(facility, approved, overrides):
    await facility.trace(approved, **overrides)
    async with Client(facility.server) as client:
        request = command(facility.order_id, run_id=str(facility.run_id))
        await error(client, "create_work_order", {"request": request}, "FORBIDDEN")


async def test_sop_search_and_grounding_enforce_facility_scope(facility, approved):
    tenant_id, zone_id, chunk_id = uuid4(), uuid4(), uuid4()
    async with facility.transactions.sessions.begin() as session:
        global_chunk = await session.get(SopChunk, facility.chunk_id)
        session.add_all(
            [
                Facility(
                    id=tenant_id,
                    name="Synthetic Society",
                    slug="synthetic",
                    address_label="Fixture",
                ),
                Zone(
                    id=zone_id,
                    facility_id=tenant_id,
                    building_code="tower-a",
                    floor_code="G",
                    zone_code="pump",
                    label="Synthetic pump room",
                    svg_element_id="zone-pump",
                ),
                SopChunk(
                    id=chunk_id,
                    facility_id=tenant_id,
                    sop_key=global_chunk.sop_key,
                    version=global_chunk.version,
                    domain=global_chunk.domain,
                    source_path="synthetic/tenant.md",
                    section_anchor=global_chunk.section_anchor,
                    chunk_index=0,
                    body=global_chunk.body,
                    embedding=global_chunk.embedding,
                    embedding_model=global_chunk.embedding_model,
                ),
            ]
        )
    tenant_order = await facility.draft(facility_id=tenant_id, zone_id=zone_id)
    async with Client(facility.server) as client:
        request = search(facility, limit=8)
        demo = await call(client, "search_facility_sops", request)
        tenant = await call(
            client, "search_facility_sops", request | {"incident_id": str(tenant_order)}
        )
        assert chunk_id not in {hit.chunk_id for hit in demo.hits}
        assert {chunk_id, facility.chunk_id} <= {hit.chunk_id for hit in tenant.hits}

        # Even a mismatched historic receipt cannot approve a foreign SOP.
        async with facility.transactions.sessions.begin() as session:
            session.add(
                AgentTrace(
                    incident_id=facility.order_id,
                    run_id=facility.run_id,
                    event=RETRIEVAL_EVENT,
                    details={"evidence_revision": 1, "chunk_ids": [str(chunk_id)]},
                )
            )
        await facility.trace(
            approved,
            domain="electrical_motor",
            dispatch_ready=True,
            sop_chunk_ids=[str(chunk_id)],
        )
        issue = command(facility.order_id, run_id=str(facility.run_id))
        await error(client, "create_work_order", {"request": issue}, "FORBIDDEN")


@pytest.mark.parametrize(
    "reason",
    ["unretrieved", "inactive", "wrong_domain", "invalid_part", "stale_revision"],
)
async def test_fails_closed_on_ungrounded_decisions(facility, approved, reason):
    async with Client(facility.server) as client:
        hits = await call(client, "search_facility_sops", search(facility, limit=1))
        retrieved = hits.hits[0].chunk_id
        overrides = {"domain": "electrical_motor", "dispatch_ready": True}
        chunk_id = retrieved
        if reason == "unretrieved":
            chunk_id = uuid4()
        elif reason == "inactive":
            async with facility.transactions.sessions() as session:
                chunk_id = await session.scalar(
                    select(SopChunk.id).where(SopChunk.active.is_(False))
                )
        elif reason == "wrong_domain":
            overrides["domain"] = "plumbing"
        elif reason == "invalid_part":
            overrides["parts"] = [
                ApprovedPart(
                    name="Relay", part_number="EL-10", evidence_chunk_id=retrieved
                ).model_dump(mode="json")
            ]
        elif reason == "stale_revision":
            async with facility.transactions.sessions.begin() as session:
                await session.execute(
                    update(WorkOrder)
                    .where(WorkOrder.id == facility.order_id)
                    .values(evidence_revision=2)
                )
            overrides["evidence_revision"] = 2
        await facility.trace(approved, sop_chunk_ids=[str(chunk_id)], **overrides)
        request = command(facility.order_id, run_id=str(facility.run_id))
        await error(client, "create_work_order", {"request": request}, "FORBIDDEN")

    async with facility.transactions.sessions() as session:
        order = await session.get(WorkOrder, facility.order_id)
        assert order.issued_at is None and order.parts == []


@pytest.mark.parametrize(("priority", "seconds"), [("P2", 1800), ("P3", 86400)])
async def test_deadlines_use_the_report_clock(facility, approved, priority, seconds):
    async with Client(facility.server) as client:
        await call(client, "search_facility_sops", search(facility, limit=1))
        await facility.trace(
            approved,
            priority=priority,
            domain="electrical_motor",
            dispatch_ready=True,
            sop_chunk_ids=[str(facility.chunk_id)],
        )
        issued = await call(
            client,
            "create_work_order",
            command(facility.order_id, run_id=str(facility.run_id)),
        )
    assert issued.ack_due_at == NOW + timedelta(seconds=seconds, minutes=-10)


async def test_create_rejects_orphaned_zone_in_sqlite(facility):
    order = await facility.draft(zone_id=uuid4())
    async with Client(facility.server) as client:
        request = command(order, run_id=str(facility.run_id))
        await error(client, "create_work_order", {"request": request}, "NOT_FOUND")


async def test_provider_failure_and_model_mismatch_are_sanitized(
    facility, monkeypatch, caplog
):
    async def fail(*_args):
        raise RuntimeError("private-provider-response")

    async with Client(facility.server) as client:
        with monkeypatch.context() as patch:
            patch.setattr(type(facility.retrieval.embedder), "embed", fail)
            await error(
                client,
                "search_facility_sops",
                {"request": search(facility)},
                "TEMPORARY_UNAVAILABLE",
            )
        async with facility.transactions.sessions.begin() as session:
            await session.execute(
                update(SopChunk)
                .where(SopChunk.id == facility.chunk_id)
                .values(embedding_model="other")
            )
        await error(
            client,
            "search_facility_sops",
            {"request": search(facility)},
            "TEMPORARY_UNAVAILABLE",
        )
    assert "private-provider-response" not in caplog.text


async def test_search_rechecks_run_after_embedding(facility, monkeypatch):
    embed = type(facility.retrieval.embedder).embed

    async def supersede(self, http, query):
        async with facility.transactions.sessions.begin() as session:
            await session.execute(
                update(WorkOrder)
                .where(WorkOrder.id == facility.order_id)
                .values(run_id=uuid4())
            )
        return await embed(self, http, query)

    monkeypatch.setattr(type(facility.retrieval.embedder), "embed", supersede)
    async with Client(facility.server) as client:
        await error(
            client, "search_facility_sops", {"request": search(facility)}, "CONFLICT"
        )
    async with facility.transactions.sessions() as session:
        assert await session.scalar(select(func.count()).select_from(AgentTrace)) == 0


async def test_assignment_once_with_concurrent_calls(facility):
    order = await facility.issued()
    first = AssignTechnicianIn(work_order_id=order, request_id=uuid4())
    second = AssignTechnicianIn(work_order_id=order, request_id=uuid4())
    results = await asyncio.gather(
        facility.orders.assign(first), facility.orders.assign(second)
    )
    assert {result.outcome for result in results} == {"assigned", "already_assigned"}
    assert {result.technician_id for result in results} == {facility.technician_id}
    assert await facility.orders.assign(first) == results[0]


async def test_dispatch_hold_and_eligible_roster_replay(facility):
    order = await facility.issued()
    held = await facility.issued(dispatch_ready=False)
    async with Client(facility.server) as client:
        result = await call(client, "assign_technician", command(held))
        assert (result.outcome, result.technician_id) == ("dispatch_held", None)
        async with facility.transactions.sessions.begin() as session:
            await session.execute(update(Technician).values(on_duty=False))
        request = command(order)
        empty = await call(client, "assign_technician", request)
        assert (empty.outcome, empty.technician_id) == ("no_eligible_technician", None)
        async with facility.transactions.sessions.begin() as session:
            await session.execute(
                update(Technician)
                .where(Technician.id == facility.technician_id)
                .values(on_duty=True)
            )
        assert await call(client, "assign_technician", request) == empty
        assert (
            await call(client, "assign_technician", command(order))
        ).outcome == "assigned"


async def test_projection_uses_all_active_orders_and_versions_visible_state(facility):
    urgent = await facility.issued(priority="P2")
    critical = await facility.issued(status="acknowledged", acknowledged_at=NOW)
    request = UpdateDigitalTwinIn(work_order_id=urgent, request_id=uuid4())
    first = await facility.orders.project(request)
    assert (first.state, first.version, first.changed) == ("critical", 1, True)
    lower = await facility.issued(priority="P3")
    same_state = await facility.orders.project(
        request.model_copy(update={"request_id": uuid4()})
    )
    assert (same_state.state, same_state.version, same_state.changed) == (
        "critical",
        1,
        False,
    )
    async with facility.transactions.sessions.begin() as session:
        zone = await session.get(Zone, facility.zone_id)
        assert zone.active_incident_ids == sorted(map(str, [urgent, critical, lower]))
        await session.execute(
            update(WorkOrder).where(WorkOrder.id == critical).values(status="resolved")
        )
    assert await facility.orders.project(request) == first
    next_state = await facility.orders.project(
        request.model_copy(update={"request_id": uuid4()})
    )
    assert (next_state.state, next_state.version, next_state.changed) == (
        "urgent",
        2,
        True,
    )
    async with facility.transactions.sessions.begin() as session:
        await session.execute(
            update(WorkOrder)
            .where(WorkOrder.id.in_([urgent, lower]))
            .values(status="resolved")
        )
    clear = await facility.orders.project(
        request.model_copy(update={"request_id": uuid4()})
    )
    assert (clear.state, clear.version, clear.changed) == ("clear", 3, True)


@pytest.mark.parametrize(
    ("fields", "outcome"),
    [
        ({"status": "open", "ack_due_at": NOW + timedelta(microseconds=1)}, "not_due"),
        ({"status": "open", "ack_due_at": NOW}, "escalated"),
        ({"status": "assigned", "ack_due_at": NOW - timedelta(seconds=1)}, "escalated"),
        ({"status": "acknowledged", "acknowledged_at": NOW}, "acknowledged"),
        ({"status": "open", "acknowledged_at": NOW}, "acknowledged"),
        ({"status": "resolved", "escalated_at": NOW}, "closed"),
        ({"issued_at": None, "status": "reported"}, "closed"),
        ({"priority": "P2"}, "not_p1"),
        ({"priority": "P3"}, "not_p1"),
    ],
)
async def test_escalation_eligibility(facility, fields, outcome):
    order_id = await facility.issued(**fields)
    async with Client(facility.server) as client:
        result = await call(client, "escalate_sla", command(order_id))
    assert result.outcome == outcome
    assert result.escalated_at == (NOW if outcome == "escalated" else None)
    async with facility.transactions.sessions() as session:
        count = await session.scalar(
            select(func.count())
            .select_from(AgentTrace)
            .where(AgentTrace.event == SLA_ESCALATED_EVENT)
        )
        assert count == int(outcome == "escalated")


async def test_concurrent_escalation_with_retry_and_fresh_keys(facility):
    order_id = await facility.issued()
    first = EscalateSlaIn(work_order_id=order_id, request_id=uuid4())
    second = first.model_copy(update={"request_id": uuid4()})
    results = await asyncio.gather(
        facility.orders.escalate(first),
        facility.orders.escalate(first),
        facility.orders.escalate(second),
    )
    assert results[0] == results[1]
    assert {result.outcome for result in results} == {"escalated", "already_escalated"}
    assert {result.escalated_at for result in results} == {NOW}
    async with facility.transactions.sessions() as session:
        events = list(await session.scalars(select(AgentTrace.event)))
        assert events.count(SLA_ESCALATED_EVENT) == 1
        assert events.count("tool.escalate_sla") == 2
        assert (await session.get(Zone, facility.zone_id)).projection_dirty


async def test_pending_escalation_rechecks_acknowledgement_after_lock(facility):
    order_id = await facility.issued()
    async with facility.transactions.write() as session:
        _, order = await facility.transactions.lock_order(session, order_id)
        task = asyncio.create_task(
            facility.orders.escalate(
                EscalateSlaIn(work_order_id=order_id, request_id=uuid4())
            )
        )
        await asyncio.sleep(0)
        order.status = "acknowledged"
        order.acknowledged_at = NOW
    outcome = await task
    assert outcome.outcome == "acknowledged"
    async with facility.transactions.sessions() as session:
        assert (await session.get(WorkOrder, order_id)).escalated_at is None
        events = list(await session.scalars(select(AgentTrace.event)))
        assert SLA_ESCALATED_EVENT not in events


async def test_fresh_sla_request_reevaluates_deadline(facility, monkeypatch):
    deadline = NOW + timedelta(seconds=1)
    order_id = await facility.issued(ack_due_at=deadline)
    request = EscalateSlaIn(work_order_id=order_id, request_id=uuid4())
    assert (await facility.orders.escalate(request)).outcome == "not_due"

    async def clock(_session):
        return deadline

    monkeypatch.setattr(facility.transactions, "now", clock)
    assert (await facility.orders.escalate(request)).outcome == "not_due"
    fresh = await facility.orders.escalate(
        request.model_copy(update={"request_id": uuid4()})
    )
    assert (fresh.outcome, fresh.escalated_at) == ("escalated", deadline)


async def test_failed_receipt_rolls_back_escalation(facility):
    order_id = await facility.issued()
    async with facility.engine.begin() as connection:
        await connection.execute(
            text("""
            CREATE TRIGGER fail_receipt BEFORE INSERT ON agent_traces
            WHEN NEW.event = 'tool.escalate_sla'
            BEGIN SELECT RAISE(ABORT, 'test receipt failure'); END
        """)
        )
    request = command(order_id)
    async with Client(facility.server) as client:
        await error(
            client, "escalate_sla", {"request": request}, "TEMPORARY_UNAVAILABLE"
        )
        async with facility.transactions.sessions() as session:
            assert (await session.get(WorkOrder, order_id)).escalated_at is None
            assert not (await session.get(Zone, facility.zone_id)).projection_dirty
            assert (
                await session.scalar(select(func.count()).select_from(AgentTrace)) == 0
            )
        async with facility.engine.begin() as connection:
            await connection.execute(text("DROP TRIGGER fail_receipt"))
        assert (await call(client, "escalate_sla", request)).outcome == "escalated"
