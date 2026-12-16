import sys
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from conftest import BODY, NOW, TOKEN
from fastmcp import Client
from fastmcp.client.transports import StdioTransport, StreamableHttpTransport
from sqlalchemy import select

from sitetwin_contracts.decisions import RETRIEVAL_EVENT, ApprovedPart
from sitetwin_contracts.mcp import (
    AssignTechnicianOut,
    CreateWorkOrderOut,
    EscalateSlaOut,
    SearchFacilitySopsOut,
    UpdateDigitalTwinOut,
)
from sitetwin_facility_db.models import AgentTrace, WorkOrder, Zone
from sitetwin_mcp.server import build_server

OUTPUT_MODELS = {
    "search_facility_sops": SearchFacilitySopsOut,
    "create_work_order": CreateWorkOrderOut,
    "assign_technician": AssignTechnicianOut,
    "update_digital_twin": UpdateDigitalTwinOut,
    "escalate_sla": EscalateSlaOut,
}


def command(order_id, **fields):
    return {"work_order_id": str(order_id), "request_id": str(uuid4()), **fields}


def search(facility, **fields):
    return {
        "incident_id": str(facility.order_id),
        "run_id": str(facility.run_id),
        "query": "smoke at a motor",
        "domain": "electrical_motor",
        **fields,
    }


async def call(client, name, request):
    reply = await client.call_tool_mcp(name, {"request": request})
    assert not reply.isError, reply.content
    assert reply.structuredContent is not None
    return OUTPUT_MODELS[name].model_validate(reply.structuredContent)


async def error(client, name, arguments, code):
    reply = await client.call_tool_mcp(name, arguments)
    assert reply.isError
    assert reply.structuredContent is None
    assert len(reply.content) == 1
    assert reply.content[0].text == code


async def test_discovery_and_five_tool_workflow(facility, approved):
    async with Client(facility.server) as client:
        tools = {tool.name: tool for tool in await client.list_tools()}
        assert set(tools) == set(OUTPUT_MODELS)
        for name, model in OUTPUT_MODELS.items():
            tool = tools[name]
            assert set(tool.inputSchema["properties"]) == {"request"}
            assert tool.inputSchema["required"] == ["request"]
            assert tool.inputSchema["additionalProperties"] is False
            assert (
                tool.inputSchema["properties"]["request"]["additionalProperties"]
                is False
            )
            assert tool.outputSchema["additionalProperties"] is False
            assert set(tool.outputSchema["required"]) == set(model.model_fields)

        retrieved = await call(client, "search_facility_sops", search(facility))
        assert [hit.chunk_id.int for hit in retrieved.hits] == [1, 4, 5]
        first = retrieved.hits[0]
        assert first.excerpt == BODY
        assert first.excerpt.split()[1] == "SOP-ELEC-01"
        assert first.version == "1.1.0"
        assert first.section_anchor == "smoke-at-motor"
        assert first.cosine_distance == pytest.approx(0)
        assert retrieved.hits[-1].cosine_distance == pytest.approx(2)
        assert (
            await call(
                client, "search_facility_sops", search(facility, domain="hvac_ac")
            )
        ).hits == []

        decision = approved.model_copy(
            update={
                "domain": "electrical_motor",
                "dispatch_ready": True,
                "sop_chunk_ids": [first.chunk_id],
                "parts": [
                    ApprovedPart(
                        name="Relay",
                        part_number="EL-104",
                        evidence_chunk_id=first.chunk_id,
                    )
                ],
                "part_disposition": "supported",
            }
        )
        await facility.trace(decision)
        create = command(facility.order_id, run_id=str(facility.run_id))
        issued = await call(client, "create_work_order", create)
        assert issued.sop_chunk_ids == [first.chunk_id]
        assert issued.domain == "electrical_motor"
        assert issued.zone_id == facility.zone_id
        assert issued.status == "open"
        assert issued.ack_due_at == NOW - timedelta(minutes=5)

        assigned = await call(client, "assign_technician", command(facility.order_id))
        assert assigned.outcome == "assigned"
        assert assigned.technician_id == facility.technician_id
        assert (await call(client, "create_work_order", create)) == issued

        updated = await call(client, "update_digital_twin", command(facility.order_id))
        assert (updated.state, updated.version, updated.changed) == (
            "critical",
            1,
            True,
        )
        escalated = await call(client, "escalate_sla", command(facility.order_id))
        assert (escalated.outcome, escalated.escalated_at) == ("escalated", NOW)
        updated = await call(client, "update_digital_twin", command(facility.order_id))
        assert (updated.state, updated.version, updated.changed) == (
            "escalated",
            2,
            True,
        )

    async with facility.transactions.sessions() as session:
        order = await session.get(WorkOrder, facility.order_id)
        zone = await session.get(Zone, facility.zone_id)
        traces = list(
            await session.scalars(
                select(AgentTrace.details)
                .where(AgentTrace.event == RETRIEVAL_EVENT)
                .order_by(AgentTrace.id)
            )
        )
        assert (
            order.status == "assigned" and order.technician_id == facility.technician_id
        )
        assert order.parts == [decision.parts[0].model_dump(mode="json")]
        assert zone.active_incident_ids == [str(order.id)]
        assert not zone.projection_dirty
        assert traces == [
            {
                "evidence_revision": 1,
                "chunk_ids": [str(UUID(int=id_)) for id_ in (1, 4, 5)],
            },
            {"evidence_revision": 1, "chunk_ids": []},
        ]


@pytest.mark.parametrize("tool", OUTPUT_MODELS)
async def test_invalid_arguments_and_missing_incident(facility, tool, caplog):
    request = (
        search(facility, incident_id=str(uuid4()))
        if tool == "search_facility_sops"
        else command(
            uuid4(),
            **({"run_id": str(facility.run_id)} if tool == "create_work_order" else {}),
        )
    )
    async with Client(facility.server) as client:
        for arguments in (
            {},
            {"request": "private-placeholder"},
            {"request": request | {"unknown": "private-placeholder"}},
            {"request": request, "unknown": "private-placeholder"},
            {
                "request": request
                | {
                    (
                        "incident_id"
                        if tool == "search_facility_sops"
                        else "request_id"
                    ): "private-placeholder"
                }
            },
        ):
            await error(client, tool, arguments, "INVALID_INPUT")
        await error(client, tool, {"request": request}, "NOT_FOUND")
    assert "private-placeholder" not in caplog.text


@pytest.mark.parametrize(
    "fields",
    [
        {"limit": 0},
        {"limit": 9},
        {"limit": "4"},
        {"limit": True},
        {"domain": "electrical"},
        {"query": "   "},
        {"query": "\x00"},
        {"query": "x" * 1001},
    ],
)
async def test_search_bounds(facility, fields):
    async with Client(facility.server) as client:
        await error(
            client,
            "search_facility_sops",
            {"request": search(facility, **fields)},
            "INVALID_INPUT",
        )


async def test_stale_runs_and_replay_conflict(facility, approved):
    async with Client(facility.server) as client:
        stale = str(uuid4())
        await error(
            client,
            "search_facility_sops",
            {"request": search(facility, run_id=stale)},
            "CONFLICT",
        )
        create = command(facility.order_id, run_id=str(facility.run_id))
        await error(client, "create_work_order", {"request": create}, "FORBIDDEN")
        await facility.trace(approved, evidence_revision=0)
        await error(client, "create_work_order", {"request": create}, "CONFLICT")
        await facility.trace(approved)
        assert (await call(client, "create_work_order", create)).dispatch_ready is False
        await error(
            client,
            "create_work_order",
            {"request": create | {"run_id": stale}},
            "CONFLICT",
        )
        different_order = await facility.draft()
        await error(
            client,
            "create_work_order",
            {"request": create | {"work_order_id": str(different_order)}},
            "CONFLICT",
        )


async def test_transport_stdio(facility):
    transport = StdioTransport(
        command=sys.executable,
        args=["-m", "sitetwin_mcp", "--transport", "stdio"],
        env={"DATABASE_URL": facility.database_url, "EMBEDDING_PROVIDER": "local"},
        keep_alive=False,
    )
    async with Client(transport, timeout=30) as client:
        assert {tool.name for tool in await client.list_tools()} == set(OUTPUT_MODELS)
        result = await call(client, "search_facility_sops", search(facility, limit=1))
        assert result.hits[0].excerpt == BODY


async def test_authenticated_http(facility):
    server = build_server(facility.orders, facility.retrieval, bearer_token=TOKEN)
    app = server.http_app(path="/mcp", stateless_http=True)

    def http_client(**kwargs):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), **kwargs)

    async with app.router.lifespan_context(app):
        async with http_client() as client:
            for headers in ({}, {"Authorization": "Bearer wrong-token"}):
                reply = await client.post(
                    "http://testserver/mcp", headers=headers, json={}
                )
                assert reply.status_code == 401
            # Stateless Streamable HTTP has no server-initiated GET stream.
            assert (await client.get("http://testserver/mcp")).status_code == 405
            assert (await client.delete("http://testserver/mcp")).status_code == 401
        transport = StreamableHttpTransport(
            "http://testserver/mcp",
            headers={"Authorization": f"Bearer {TOKEN}"},
            httpx_client_factory=http_client,
        )
        async with Client(transport) as client:
            assert {tool.name for tool in await client.list_tools()} == set(
                OUTPUT_MODELS
            )
            result = await call(
                client, "search_facility_sops", search(facility, limit=1)
            )
            assert result.hits[0].chunk_id == facility.chunk_id


async def test_sse_requires_auth_on_stream_and_messages(facility):
    server = build_server(facility.orders, facility.retrieval, bearer_token=TOKEN)
    app = server.http_app(path="/sse", transport="sse")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
        assert (await client.get("http://testserver/sse")).status_code == 401
        assert (
            await client.post("http://testserver/messages/", json={})
        ).status_code == 401
