import asyncio
import base64
import hashlib
import json
import os
import socket
from contextlib import asynccontextmanager, nullcontext
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4, uuid5

import httpx
import pytest
import uvicorn
from PIL import Image, ImageDraw
from pydantic import SecretStr
from pydantic_ai.exceptions import ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.messages import (
    BinaryContent,
    ModelResponse,
    ToolCallPart,
    UserPromptPart,
)
from pydantic_ai.models.function import FunctionModel
from sqlalchemy import insert, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from sitetwin_api.ingest_sops import seed
from sitetwin_api.intake import MAX_PHOTO_BYTES
from sitetwin_api.main import build_pipeline, create_app
from sitetwin_api.mcp_client import FacilityClient, ToolFailure
from sitetwin_api.settings import Settings
from sitetwin_api.worker import recover
from sitetwin_contracts.decisions import SLA_ESCALATED_EVENT
from sitetwin_contracts.mcp import AssignTechnicianIn, AssignTechnicianOut
from sitetwin_facility_db.embeddings import Embedder
from sitetwin_facility_db.models import (
    AgentTrace,
    Base,
    SopChunk,
    Technician,
    WorkOrder,
)
from sitetwin_mcp.orders import OrderOperations
from sitetwin_mcp.retrieval import SopRetrieval
from sitetwin_mcp.server import build_server
from sitetwin_mcp.transactions import Transactions

SOPS = Path(__file__).resolve().parents[3] / "data" / "sops"
REPORTS = "/api/v1/reports"
ORDERS = "/api/v1/work-orders"
ZONES = "/api/v1/twin/zones"
STREAM = "/api/v1/twin/stream"
SWEEP = "/api/v1/sla/sweep"
MCP_TOKEN = "synthetic-mcp-token"
PROFILE = {
    "duration_seconds": 3.0,
    "rms_dbfs": -38.0,
    "dominant_frequency_hz": 250,
    "spectral_centroid_hz": 420,
    "clipping_ratio": 0,
}
GPS = {"lat": 12.375, "lng": 77.625}


def auth(role: str) -> dict[str, str]:
    return {"Authorization": f"Bearer synthetic-{role}-token"}


@pytest.fixture
def photo():
    image = Image.new("RGB", (240, 240), "#93989e")
    draw = ImageDraw.Draw(image)
    draw.rectangle((30, 40, 210, 200), fill="#192645", outline="white", width=4)
    for x in range(50, 200, 10):
        draw.line((x, 140, x, 180), fill="#efa879", width=3)
    buffer = BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


def fields():
    return {
        "incident_id": str(uuid4()),
        "building_code": "demo",
        "floor_code": "B",
        "zone_code": "pump-room",
    }


def json_report(data, photo):
    return {**data, "photo": base64.b64encode(photo).decode()}


class AssessmentDouble:
    def __init__(self) -> None:
        self.mode = "P1"
        self.calls = []
        self.retrieval_counts = []
        self.failures = []

    def respond(self, messages, info):
        if self.failures:
            raise self.failures.pop(0)
        if self.mode == "unavailable":
            raise RuntimeError("Synthetic model outage")
        user = next(
            part for part in messages[-1].parts if isinstance(part, UserPromptPart)
        )
        prompt, image = user.content
        assert isinstance(image, BinaryContent) and image.media_type == "image/jpeg"
        payload = json.loads(prompt)
        self.calls.append(payload)
        self.retrieval_counts.append(len(payload["procedures"]))
        outcome = {
            "photo": "usable",
            "domain": "electrical_motor",
            "priority": "P1",
            "confidence": 0.96,
            "observations": ["smoke_at_motor"],
            "citations": [],
            "parts": [],
        }
        if self.mode in {"irrelevant", "blurry", "contradictory"}:
            outcome.update(photo=self.mode, domain=None, priority=None, observations=[])
        elif self.mode == "plumbing_fitting":
            outcome.update(
                domain="plumbing",
                priority="P2",
                observations=["fitting_leak"],
                citations=[
                    procedure["citation_id"]
                    for procedure in payload["procedures"]
                    if procedure["citation_id"] == "SOP-PLUMB-01"
                ],
            )
        else:
            anchors = {
                "P2": ("pump-will-not-start", "pump_failure"),
                "P3": ("failed-indicator", "indicator_failure"),
            }
            anchor, cue = anchors.get(self.mode, ("smoke-at-motor", "smoke_at_motor"))
            outcome.update(
                observations=[cue], priority=self.mode if self.mode in anchors else "P1"
            )
            hit = next(
                (p for p in payload["procedures"] if p["section_anchor"] == anchor),
                None,
            )
            if hit:
                assert "chunk_id" not in hit and "version" not in hit
                citations = [hit["citation_id"]]
                if self.mode in {"fake_id", "fake_id_p2"}:
                    citations = ["SOP-FAKE-99"]
                if self.mode == "mixed_fabricated":
                    citations.append("SOP-FAKE-99")
                if self.mode == "fake_id_p2":
                    outcome.update(priority="P2", observations=["pump_failure"])
                if self.mode == "understated_p1":
                    outcome["priority"] = "P2"
                outcome["citations"] = citations
                if self.mode == "fake_part":
                    outcome["parts"] = [
                        {
                            "name": "Overload relay",
                            "part_number": "INVENTED-999",
                            "citation_id": hit["citation_id"],
                        }
                    ]
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, outcome)])


@asynccontextmanager
async def serve(app):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        host, port = listener.getsockname()
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                lifespan="on",
                ws="none",
                access_log=False,
                log_level="critical",
                forwarded_allow_ips="",
            )
        )
        server.capture_signals = nullcontext
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            async with asyncio.timeout(5):
                while not server.started:
                    if task.done():
                        await task
                        raise RuntimeError("Integration server startup failed")
                    await asyncio.sleep(0.01)
            yield f"http://{host}:{port}"
        finally:
            server.should_exit = True
            async with asyncio.timeout(5):
                await task


@pytest.fixture
async def db(tmp_path):
    postgres_url = os.getenv("SITETWIN_TEST_POSTGRES_URL")
    embedder = Embedder("local", "token-hash-v1")
    if postgres_url:
        admin = create_async_engine(postgres_url)
        schema = f"pr5_{uuid4().hex}"
        async with admin.begin() as connection:
            await connection.execute(text(f"CREATE SCHEMA {schema}"))
        engine = create_async_engine(
            postgres_url,
            connect_args={"server_settings": {"search_path": f"{schema},public"}},
        )
    else:
        engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.db'}")
    try:
        async with engine.begin() as connection:
            # Public is on the search path for pgvector. Create this schema's tables
            # even when PostgreSQL can already see the migrated tables in public.
            await connection.run_sync(
                lambda sync: Base.metadata.create_all(sync, checkfirst=False)
            )
        await seed(engine, SOPS, embedder)
        yield engine
    finally:
        await engine.dispose()
        if postgres_url:
            async with admin.begin() as connection:
                await connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
            await admin.dispose()


@pytest.fixture
async def live(db, tmp_path, request):
    model, report_limit = getattr(request, "param", (AssessmentDouble, 5))
    model = model()
    unauthorized_technician_id = uuid4()
    sessions = async_sessionmaker(db)
    async with sessions.begin() as session:
        technician_id = await session.scalar(
            select(Technician.id).where(Technician.trade == "electrical_motor")
        )
        await session.execute(
            insert(Technician).values(
                id=unauthorized_technician_id,
                display_name="Other synthetic technician",
                trade="electrical_motor",
                on_duty=False,
            )
        )

    async with httpx.AsyncClient() as embedding_http:
        transactions = Transactions(db)
        mcp_server = build_server(
            OrderOperations(
                transactions,
                {
                    "P1": timedelta(minutes=5),
                    "P2": timedelta(minutes=30),
                    "P3": timedelta(days=1),
                },
            ),
            SopRetrieval(
                transactions, Embedder("local", "token-hash-v1"), embedding_http
            ),
            bearer_token=MCP_TOKEN,
        )
        async with serve(
            mcp_server.http_app(path="/mcp", stateless_http=True)
        ) as mcp_url:
            settings = Settings(
                mcp_url=f"{mcp_url}/mcp",
                mcp_auth_token=MCP_TOKEN,
                session_secret="synthetic-receipt-secret-for-testing",
                auth_tokens={
                    f"synthetic-{role}-token": {"role": role, "subject": role}
                    for role in ("resident", "guard", "manager", "internal")
                }
                | {
                    "synthetic-technician-token": {
                        "role": "technician",
                        "subject": str(technician_id),
                    },
                    "synthetic-other-token": {
                        "role": "technician",
                        "subject": str(unauthorized_technician_id),
                    },
                },
                upload_dir=tmp_path / "photos",
                reports_per_ip=report_limit,
                sla_poll_seconds=0,
                enable_demo_sla_simulation=True,
                sse_poll_seconds=0.05,
                site_latitude=GPS["lat"],
                site_longitude=GPS["lng"],
            )
            app = create_app(
                settings,
                engine=db,
                model=FunctionModel(model.respond, model_name="fixture-multimodal"),
            )
            async with (
                serve(app) as api_url,
                httpx.AsyncClient(base_url=api_url, timeout=30) as client,
            ):
                yield client, model, sessions, technician_id, settings


async def next_event(lines, desired, *, matches=lambda payload: True):
    async with asyncio.timeout(5):
        event = None
        async for line in lines:
            if line.startswith("event: "):
                event = line.removeprefix("event: ")
            if event == desired and line.startswith("data: "):
                payload = json.loads(line.removeprefix("data: "))
                if matches(payload):
                    return payload
    raise AssertionError(f"Stream closed before {desired}")


async def get_traces(client, incident_id):
    response = await client.get(
        f"/api/v1/incidents/{incident_id}/traces", headers=auth("manager")
    )
    assert response.status_code == 200
    traces = response.json()
    assert [row["id"] for row in traces] == sorted(row["id"] for row in traces)
    return traces


async def test_order_detail_retained_thumbnail_and_progress(live, photo):
    client, _, sessions, tech_id, settings = live
    profile = PROFILE | {
        "peak_dbfs": -20,
        "pattern": "steady",
        "band_energy": [0.1, 0.8, 0.1],
    }
    data = fields() | {"acoustic_profile": profile}
    incident = data["incident_id"]
    path = f"{ORDERS}/{incident}"
    progress_url = f"/api/v1/incidents/{incident}/progress"
    assert (await client.get(progress_url, headers=auth("resident"))).status_code == 404
    submitted = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert submitted.status_code == 200
    detail = await client.get(f"{path}/detail", headers=auth("manager"))
    assert detail.status_code == 200
    body = detail.json()
    assert body["display_code"] == f"WO-{incident[:8].upper()}"
    assert body["acoustic_profile"] == profile
    assert body["model_name"] == "fixture-multimodal"
    assert body["has_photo_thumbnail"] and body["can_simulate_sla_breach"]
    sop = body["grounded_sops"][0]
    assert sop["title"] == "Smoke or overheating at a motor"
    assert sop["citation_id"] == "SOP-ELEC-01"
    assert sop["safety"] and sop["common_spares"]
    assert (
        sop["safety"][0] in sop["excerpt"] and sop["common_spares"][0] in sop["excerpt"]
    )
    async with sessions() as session:
        roster = await session.get(Technician, tech_id)
        chunk = await session.get(SopChunk, UUID(sop["chunk_id"]))
    assert body["technician"] == {"name": roster.display_name, "trade": roster.trade}
    assert sop["excerpt"] == chunk.body
    assert body["part_disposition"] == "verify_on_site" and body["parts"] == []
    technician = (await client.get(f"{path}/detail", headers=auth("technician"))).json()
    assert technician["technician"] == body["technician"]
    assert not technician["can_simulate_sla_breach"]

    thumb = await client.get(f"{path}/thumbnail", headers=auth("technician"))
    assert thumb.status_code == 200
    assert "no-store" in thumb.headers["cache-control"]
    assert thumb.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(thumb.content)) as image:
        assert max(image.size) <= 480 and not image.getexif()
    assert (
        await client.get(f"{path}/thumbnail", headers=auth("other"))
    ).status_code == 404
    assert (
        await client.get(f"{path}/detail", headers=auth("other"))
    ).status_code == 404
    assert (
        await client.get(f"{path}/thumbnail", headers=auth("resident"))
    ).status_code == 403
    retained = next(settings.upload_dir.glob("*.jpg"))
    expired = datetime.now(UTC).timestamp() - settings.photo_retention_seconds - 5
    os.utime(retained, (expired, expired))
    assert (
        await client.get(f"{path}/thumbnail", headers=auth("manager"))
    ).status_code == 404
    assert not (await client.get(f"{path}/detail", headers=auth("manager"))).json()[
        "has_photo_thumbnail"
    ]

    progress = (await client.get(progress_url, headers=auth("resident"))).json()
    assert progress == {
        "report": submitted.json(),
        "sensors": "complete",
        "sops": "complete",
        "work_order": "complete",
        "twin": "complete",
        "finished": True,
    }
    assert (await client.get(progress_url, headers=auth("guard"))).status_code == 404
    assert (
        await client.get(progress_url, headers=auth("technician"))
    ).status_code == 403
    traces = await get_traces(client, incident)
    assessment = next(row for row in traces if row["event"] == "assessment.completed")
    assert assessment["details"]["model_name"] == "fixture-multimodal"


async def test_demo_sla_sweep_is_guarded_scoped_and_live(live, db, photo):
    client, _, sessions, _, settings = live
    data = fields()
    incident = data["incident_id"]
    for payload in (data, other := fields()):
        submitted = await client.post(
            REPORTS, json=json_report(payload, photo), headers=auth("resident")
        )
        assert submitted.status_code == 200
    async with sessions.begin() as session:
        other_order = await session.get(WorkOrder, UUID(other["incident_id"]))
        other_order.ack_due_at = datetime.now(UTC) - timedelta(seconds=5)
    path = f"{ORDERS}/{incident}/simulate-sla-breach"
    assert (await client.post(path, headers=auth("technician"))).status_code == 403
    disabled = create_app(
        settings.model_copy(update={"enable_demo_sla_simulation": False}),
        engine=db,
        model=FunctionModel(AssessmentDouble().respond),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=disabled), base_url="http://test"
    ) as disabled_client:
        assert (
            await disabled_client.post(path, headers=auth("manager"))
        ).status_code == 404
    async with client.stream("GET", STREAM, headers=auth("manager")) as stream:
        lines = stream.aiter_lines()
        await next_event(lines, "snapshot")
        result = await client.post(path, headers=auth("manager"))
        assert result.status_code == 200
        assert result.json() == {
            "checked": 1,
            "escalated": 1,
            "zones_reconciled": 1,
            "failures": 0,
        }
        changed = await next_event(
            lines, "escalation", matches=lambda order: order["id"] == incident
        )
        assert changed["sla_state"] == "escalated"
        projection = await next_event(
            lines, "zone", matches=lambda zone: zone["view_state"] == "escalated"
        )
        assert any(order["id"] == incident for order in projection["active_incidents"])
    assert (await client.post(path, headers=auth("manager"))).status_code == 409
    traces = await get_traces(client, incident)
    assert sum(row["event"] == "demo.sla_breach_simulated" for row in traces) == 1
    assert sum(row["event"] == SLA_ESCALATED_EVENT for row in traces) == 1
    async with sessions() as session:
        assert (
            await session.get(WorkOrder, UUID(other["incident_id"]))
        ).escalated_at is None
    await client.post(
        f"{ORDERS}/{other['incident_id']}/acknowledge", headers=auth("manager")
    )
    assert (
        await client.post(
            f"{ORDERS}/{other['incident_id']}/simulate-sla-breach",
            headers=auth("manager"),
        )
    ).status_code == 409


@pytest.mark.parametrize("optional_sensors", [True, False])
async def test_report_to_wire_tools_and_live_sse(live, photo, optional_sensors):
    client, model, sessions, technician_id, _ = live
    assert (await client.get("/health")).json() == {"database": True, "mcp": True}
    data = fields()
    async with client.stream("GET", STREAM, headers=auth("manager")) as stream:
        assert stream.headers["content-type"].startswith("text/event-stream")
        assert stream.headers["x-accel-buffering"] == "no"
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        assert all(zone["view_state"] == "clear" for zone in snapshot["zones"])
        if optional_sensors:
            jpeg = BytesIO()
            with Image.open(BytesIO(photo)) as image:
                image.save(jpeg, format="JPEG")
            response = await client.post(
                REPORTS,
                data=data
                | {
                    "reporter_note": "  Fan\n rattles\x00near vent. ",
                    "acoustic_profile": json.dumps(PROFILE),
                    "gps": json.dumps(GPS),
                },
                files={"photo": ("fixture.jpg", jpeg.getvalue(), "image/jpeg")},
                headers=auth("resident"),
            )
        else:
            response = await client.post(
                REPORTS, json=json_report(data, photo), headers=auth("resident")
            )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == "assigned"
        assert response.json()["priority"] == "P1"
        changed = await next_event(
            lines, "work_order", matches=lambda row: row["status"] == "assigned"
        )
        assert changed["technician_id"] == str(technician_id)
        zone = await next_event(
            lines, "zone", matches=lambda row: row["view_state"] == "critical"
        )
        assert zone["active_incidents"][0]["id"] == data["incident_id"]
        assert zone["active_incidents"][0]["ack_due_at"].endswith("Z")

    assert model.calls[0]["acoustic_profile"] == (PROFILE if optional_sensors else None)
    expected_note = "Fan rattles near vent." if optional_sensors else None
    assert model.calls[0]["untrusted_reporter_note"] == expected_note
    detail = await client.get(
        f"{ORDERS}/{data['incident_id']}/detail", headers=auth("manager")
    )
    assert detail.json()["reporter_note"] == expected_note
    assert "gps" not in model.calls[0]
    traces = await get_traces(client, data["incident_id"])
    successful = [
        row["event"]
        for row in traces
        if row["event"].startswith("tool.")
        and row["event"] not in {"tool.requested", "tool.returned"}
    ]
    assert successful == [
        "tool.search_facility_sops",
        "tool.create_work_order",
        "tool.assign_technician",
        "tool.update_digital_twin",
    ]
    assert any(row["event"] == "decision.approved" for row in traces)
    assert any(row["event"] == "retrieval.citations" for row in traces)
    assert str(GPS["lat"]) not in json.dumps(traces)
    async with sessions() as session:
        order = await session.get(WorkOrder, UUID(data["incident_id"]))
        assert order.evidence["gps_status"] == (
            "match" if optional_sensors else "unavailable"
        )
        assert order.evidence["photo_key"] and "gps" not in order.evidence
    zones = (await client.get(ZONES, headers=auth("manager"))).json()["zones"]
    assert (
        next(zone for zone in zones if zone["zone_code"] == "pump-room")["view_state"]
        == "critical"
    )


@pytest.mark.parametrize(
    ("mode", "status"),
    [
        ("P2", "assigned"),
        ("P3", "assigned"),
        ("blurry", "needs_retake"),
        ("irrelevant", "needs_review"),
        ("contradictory", "needs_review"),
    ],
)
async def test_conditional_branching(live, photo, mode, status):
    client, model, _, _, _ = live
    model.mode = mode
    data = fields()
    response = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert response.status_code == 200
    assert response.json()["status"] == status
    orders = (await client.get(ORDERS, headers=auth("manager"))).json()
    assert len(orders) == 1 and orders[0]["parts"] == []
    if status == "assigned":
        assert orders[0]["priority"] == mode
    else:
        assert orders[0]["issued_at"] is None and orders[0]["technician_id"] is None
        assert not any(
            row["tool_name"] in {"assign_technician", "create_work_order"}
            for row in await get_traces(client, data["incident_id"])
        )


@pytest.mark.parametrize(
    "mode",
    [
        "fake_id",
        "mixed_fabricated",
        "fake_id_p2",
        "fake_part",
        "understated_p1",
    ],
)
async def test_grounding_rejects_fabricated_citations_and_parts(live, photo, mode):
    client, model, _, _, _ = live
    model.mode = mode
    data = fields()
    response = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert response.status_code == 200
    order = (await client.get(ORDERS, headers=auth("manager"))).json()[0]
    assert order["parts"] == []
    if mode == "fake_part":
        assert order["status"] == "assigned"
        assert order["part_disposition"] == "verify_on_site"
    else:
        assert order["technician_id"] is None
        assert order["assessment"]["citations"] == []
        assert order["assessment"]["reason"] == (
            "contradictory_evidence"
            if mode == "understated_p1"
            else "ungrounded_citation"
        )
        # A credible visual P1 can be issued with dispatch held despite invalid citations.
        assert order["priority"] == (None if mode == "fake_id_p2" else "P1")
    traces = await get_traces(client, data["incident_id"])
    evaluated = next(row for row in traces if row["event"] == "decision.evaluated")
    if mode in {"fake_id", "fake_id_p2", "mixed_fabricated"}:
        assert evaluated["details"]["rejected_citation_ids"] == ["SOP-FAKE-99"]
    assert "SOP-FAKE-99" not in json.dumps(evaluated["details"]["citations"])


async def test_plumbing_p2_dispatches_with_retrieved_plumb_01(live, photo):
    client, model, _, _, _ = live
    model.mode = "plumbing_fitting"
    data = fields() | {"floor_code": "T", "zone_code": "water-tank"}
    reply = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert reply.status_code == 200
    assert reply.json()["status"] == "assigned" and reply.json()["priority"] == "P2"
    order = (await client.get(ORDERS, headers=auth("manager"))).json()[0]
    assert order["domain"] == "plumbing"
    assert [
        citation["citation_id"] for citation in order["assessment"]["citations"]
    ] == ["SOP-PLUMB-01"]
    traces = await get_traces(client, data["incident_id"])
    evaluated = next(row for row in traces if row["event"] == "decision.evaluated")
    assert evaluated["details"]["rejected_citation_ids"] == []
    assert "tool.assign_technician" in {row["event"] for row in traces}


@pytest.mark.parametrize("retrieval_available", [True, False])
async def test_direct_danger_preempts_retake_and_does_not_wait_for_model(
    live, retrieval_available
):
    client, model, sessions, _, _ = live
    if not retrieval_available:
        async with sessions.begin() as session:
            await session.execute(
                update(SopChunk).values(embedding_model="unavailable")
            )
    data = fields() | {"immediate_danger": "smoke_at_motor"}
    response = await client.post(REPORTS, json=data, headers=auth("resident"))
    assert response.status_code == 200
    assert (
        response.json()["priority"] == "P1"
        and response.json()["branch"] == "manager_review"
    )
    assert not model.calls
    order = (await client.get(ORDERS, headers=auth("manager"))).json()[0]
    assert order["ack_due_at"] and not order["dispatch_ready"]
    trace = await get_traces(client, data["incident_id"])
    if retrieval_available:
        assert any(row["event"] == "tool.search_facility_sops" for row in trace)
    else:
        failure = next(row for row in trace if row["event"] == "tool.failed")
        assert failure["tool_name"] == "search_facility_sops"
        assert failure["details"]["code"] == "TEMPORARY_UNAVAILABLE"
    assert all(row["tool_name"] != "assign_technician" for row in trace)


async def test_acknowledged_p1_does_not_escalate_and_sse_broadcasts_sweep(live, photo):
    client, _, sessions, technician_id, _ = live
    first, second = fields(), fields()
    for data in (first, second):
        response = await client.post(
            REPORTS, json=json_report(data, photo), headers=auth("resident")
        )
        assert response.json()["status"] == "assigned"
    acknowledge = f"{ORDERS}/{first['incident_id']}/acknowledge"
    assert (await client.post(acknowledge, headers=auth("other"))).status_code == 404
    for role in ("technician", "manager"):
        reply = await client.post(acknowledge, headers=auth(role))
        assert reply.json()["sla_state"] == "acknowledged"
    for role in ("resident", "manager"):
        assert (await client.post(SWEEP, headers=auth(role))).status_code == 403

    async with sessions.begin() as session:
        await session.execute(
            update(WorkOrder).values(
                ack_due_at=datetime.now(UTC) - timedelta(seconds=1)
            )
        )
    async with client.stream("GET", STREAM, headers=auth("manager")) as stream:
        lines = stream.aiter_lines()
        await next_event(lines, "snapshot")
        result = await client.post(SWEEP, headers=auth("internal"))
        assert result.json() == {
            "checked": 1,
            "escalated": 1,
            "zones_reconciled": 1,
            "failures": 0,
        }
        escalation = await next_event(lines, "escalation")
        assert escalation["id"] == second["incident_id"]
        zone = await next_event(
            lines, "zone", matches=lambda row: row["view_state"] == "escalated"
        )
        assert zone["view_state"] == "escalated"
    assert (await client.post(SWEEP, headers=auth("internal"))).json()["escalated"] == 0
    orders = (await client.get(ORDERS, headers=auth("technician"))).json()
    assert all(row["technician_id"] == str(technician_id) for row in orders)
    assert {row["sla_state"] for row in orders} == {"acknowledged", "escalated"}
    async with sessions() as session:
        escalations = (
            await session.scalars(
                select(AgentTrace).where(AgentTrace.event == SLA_ESCALATED_EVENT)
            )
        ).all()
        assert (
            len(escalations) == 1
            and str(escalations[0].incident_id) == second["incident_id"]
        )


async def test_rate_limit_auth_and_cors(live, photo):
    client, model, _, _, settings = live
    assert (await client.post(REPORTS, json=fields())).status_code == 401
    assert (await client.get(STREAM, headers=auth("resident"))).status_code == 403
    assert (await client.get(ORDERS, headers=auth("resident"))).status_code == 403
    preflight = await client.options(
        REPORTS,
        headers={
            "Origin": settings.web_origins[0],
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.headers["access-control-allow-origin"] == settings.web_origins[0]
    for index in range(settings.reports_per_ip + 1):
        response = await client.post(
            REPORTS,
            json=json_report(fields(), photo),
            headers=auth("resident") | {"X-Forwarded-For": f"192.0.2.{index}"},
        )
        if index < settings.reports_per_ip:
            assert response.status_code == 200
    assert response.status_code == 429 and int(response.headers["retry-after"]) > 0
    assert len(model.calls) == settings.reports_per_ip


async def test_replay_retake_and_resident_trace_access(live, photo):
    client, model, _, _, _ = live
    data = fields()
    missing = await client.post(REPORTS, json=data, headers=auth("resident"))
    assert missing.json()["status"] == "needs_retake"
    retake = json_report(data | {"submission_id": str(uuid4())}, photo)
    responses = await asyncio.gather(
        *(client.post(REPORTS, json=retake, headers=auth("resident")) for _ in range(2))
    )
    assert sorted(reply.status_code for reply in responses) in ([200, 200], [200, 202])
    repeat = await client.post(REPORTS, json=retake, headers=auth("resident"))
    assert (
        repeat.json()["status"] == "assigned"
        and repeat.json()["evidence_revision"] == 1
    )
    conflict = await client.post(
        REPORTS, json=retake | {"zone_confirmed": True}, headers=auth("resident")
    )
    assert conflict.status_code == 409
    assert len(model.calls) == 1
    forbidden = await client.get(
        f"/api/v1/incidents/{data['incident_id']}/traces", headers=auth("resident")
    )
    assert forbidden.status_code == 403


async def test_autonomous_worker_escalates_with_no_dashboard(live, db, photo):
    client, _, sessions, _, settings = live
    data = fields()
    reply = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert reply.json()["status"] == "assigned"
    incident = UUID(data["incident_id"])
    async with sessions.begin() as session:
        await session.execute(
            update(WorkOrder)
            .where(WorkOrder.id == incident)
            .values(
                ack_due_at=datetime.now(UTC) - timedelta(seconds=1),
            )
        )
    app = create_app(
        settings.model_copy(update={"sla_poll_seconds": 0.05}),
        engine=db,
        model=FunctionModel(AssessmentDouble().respond),
    )
    async with serve(app), asyncio.timeout(5):
        while True:
            async with sessions() as session:
                order = await session.get(WorkOrder, incident)
                if order.escalated_at is not None:
                    break
            await asyncio.sleep(0.05)


@pytest.mark.parametrize(
    ("priority", "role", "severity"),
    [
        ("P2", "resident", "urgent"),
        ("P3", "manager", "routine"),
    ],
)
async def test_confirm_zone_resumes_existing_incident(
    live, photo, priority, role, severity
):
    client, model, _, technician_id, _ = live
    model.mode = priority
    data = fields()
    incident = data.pop("incident_id")
    payload = json_report(
        data | {"incident_id": incident, "gps": GPS | {"lat": GPS["lat"] + 0.1}},
        photo,
    )
    reporter = auth("resident")
    original = await client.post(REPORTS, json=payload, headers=reporter)
    assert original.json()["status"] == "needs_review"
    assert original.json()["zone_confirmation_required"]
    original_revision = original.json()["evidence_revision"]
    tampered = payload | {"zone_confirmed": True}
    assert (
        await client.post(REPORTS, json=tampered, headers=reporter)
    ).status_code == 409

    path = f"/api/v1/incidents/{incident}/confirm-zone"
    assert (
        await client.post(path, json=data, headers=auth("guard"))
    ).status_code == 404
    assert (
        await client.post(path, json=data, headers=auth("technician"))
    ).status_code == 403
    wrong_tag = data | {"zone_code": "different-zone"}
    assert (
        await client.post(path, json=wrong_tag, headers=auth(role))
    ).status_code == 409

    async with client.stream("GET", STREAM, headers=auth("manager")) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        assert snapshot["work_orders"][0]["zone_confirmation_required"]
        confirmations = await asyncio.gather(
            *(client.post(path, json=data, headers=auth(role)) for _ in range(2))
        )
        assert sorted(reply.status_code for reply in confirmations) in (
            [200, 200],
            [200, 202],
        )
        update_event = await next_event(
            lines, "work_order", matches=lambda row: row["status"] == "assigned"
        )
        assert update_event["id"] == incident
        assert not update_event["zone_confirmation_required"]
        assert update_event["technician_id"] == str(technician_id)
        zone = await next_event(
            lines, "zone", matches=lambda row: row["view_state"] == severity
        )
        assert zone["active_incidents"][0]["id"] == incident

    replayed = (await client.post(path, json=data, headers=auth(role))).json()
    assert replayed["status"] == "assigned" and replayed["priority"] == priority
    assert replayed["evidence_revision"] == original_revision + 1
    assert (
        await client.post(REPORTS, json=payload, headers=reporter)
    ).json() == replayed
    assert (
        await client.post(REPORTS, json=tampered, headers=reporter)
    ).status_code == 409
    traces = await get_traces(client, incident)
    events = [row["event"] for row in traces]
    assert events.count("zone.confirmed") == events.count("tool.create_work_order") == 1
    confirmation = next(row for row in traces if row["event"] == "zone.confirmed")
    resumed_events = [
        row["event"] for row in traces if row["run_id"] == confirmation["run_id"]
    ]
    assert resumed_events[0] == "zone.confirmed"
    assert {
        "tool.search_facility_sops",
        "tool.assign_technician",
        "tool.update_digital_twin",
    } <= set(resumed_events)


@pytest.mark.parametrize(
    ("grounded", "ack_before_confirm"), [(True, False), (False, False), (True, True)]
)
async def test_confirm_zone_on_issued_p1_preserves_sla(
    live, photo, grounded, ack_before_confirm
):
    client, model, _, technician_id, _ = live
    model.mode = "P1" if grounded else "fake_id"
    tag = fields()
    incident = tag.pop("incident_id")
    report = json_report(
        tag | {"incident_id": incident, "gps": GPS | {"lat": GPS["lat"] + 0.1}},
        photo,
    )
    response = await client.post(REPORTS, json=report, headers=auth("resident"))
    assert response.json()["status"] == "open"
    assert response.json()["priority"] == "P1"
    assert response.json()["reason"] == "zone_confirmation_required"
    assert response.json()["zone_confirmation_required"]
    model_calls = len(model.calls)
    manager = auth("manager")
    path = f"/api/v1/incidents/{incident}/confirm-zone"
    assert (await client.post(path, json=tag, headers=auth("guard"))).status_code == 404
    expected_status = "assigned" if grounded else "open"
    if ack_before_confirm:
        ack = await client.post(f"{ORDERS}/{incident}/acknowledge", headers=manager)
        assert ack.json()["status"] == "acknowledged"
        expected_status = "acknowledged"
    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        before = snapshot["work_orders"][0]
        assert not before["dispatch_ready"] and before["technician_id"] is None
        assert before["ack_due_at"]
        replies = await asyncio.gather(
            *(client.post(path, json=tag, headers=manager) for _ in range(2))
        )
        assert all(reply.status_code == 200 for reply in replies)
        after = await next_event(
            lines,
            "work_order",
            matches=lambda row: (
                not row["zone_confirmation_required"]
                and row["status"] == expected_status
                and bool(row["technician_id"]) is grounded
            ),
        )
        assert after["dispatch_ready"] is grounded
        assert after["technician_id"] == (str(technician_id) if grounded else None)
        for key in ("id", "reported_at", "issued_at", "ack_due_at", "acknowledged_at"):
            assert after[key] == before[key]
        assert after["id"] == incident
        if grounded and not ack_before_confirm:
            zone = await next_event(
                lines,
                "zone",
                matches=lambda row: any(
                    order["id"] == incident and order["status"] == "assigned"
                    for order in row["active_incidents"]
                ),
            )
            assert zone["view_state"] == "critical"

    replay = await client.post(path, json=tag, headers=manager)
    assert replay.json()["status"] == expected_status
    assert (
        replay.json()["evidence_revision"] == response.json()["evidence_revision"] + 1
    )
    assert len(model.calls) == model_calls
    traces = await get_traces(client, incident)
    events = [row["event"] for row in traces]
    assert events.count("zone.confirmed") == events.count("tool.create_work_order") == 1
    assert events.count("tool.assign_technician") == int(grounded)
    assert events.count("tool.update_digital_twin") == 1 + int(grounded)
    confirmation = next(row for row in traces if row["event"] == "zone.confirmed")
    assert confirmation["details"]["dispatch_released"] is grounded
    if grounded:
        assert events.index("zone.confirmed") < events.index("tool.assign_technician")


@pytest.mark.parametrize("legacy_hold", [False, True])
async def test_recovery_assigns_acknowledged_order(
    live, db, photo, monkeypatch, legacy_hold
):
    client, _, sessions, technician_id, settings = live
    real_call = FacilityClient.call

    async def fail_assignment(self, name, request, result_type, *, timeout):
        if name == "assign_technician":
            raise ToolFailure
        return await real_call(self, name, request, result_type, timeout=timeout)

    data = fields()
    incident_id = UUID(data["incident_id"])
    with monkeypatch.context() as patch:
        patch.setattr(FacilityClient, "call", fail_assignment)
        response = await client.post(
            REPORTS, json=json_report(data, photo), headers=auth("resident")
        )
    assert response.json()["status"] == "open" and response.json()["priority"] == "P1"
    manager = auth("manager")
    before = (await client.get(ORDERS, headers=manager)).json()[0]
    assert before["dispatch_ready"] and before["technician_id"] is None
    acknowledgement = await client.post(
        f"{ORDERS}/{incident_id}/acknowledge", headers=manager
    )
    assert acknowledgement.status_code == 200
    acknowledged = acknowledgement.json()
    assert acknowledged["status"] == "acknowledged" and acknowledged["acknowledged_at"]

    if legacy_hold:
        request = AssignTechnicianIn(
            work_order_id=incident_id,
            request_id=uuid5(incident_id, "assign_technician"),
        )
        async with sessions.begin() as session:
            order = await session.get(WorkOrder, incident_id)
            session.add(
                AgentTrace(
                    incident_id=incident_id,
                    run_id=order.run_id,
                    event="tool.assign_technician",
                    tool_name="assign_technician",
                    idempotency_key=request.request_id,
                    request_hash=hashlib.sha256(
                        request.model_dump_json().encode()
                    ).hexdigest(),
                    details=AssignTechnicianOut(
                        work_order_id=incident_id,
                        outcome="dispatch_held",
                        technician_id=None,
                    ).model_dump(mode="json"),
                )
            )

    pipeline = build_pipeline(settings, db, FacilityClient(settings))
    assert len(await pipeline.repo.pending_assignments()) == 1
    await recover(pipeline)
    await recover(pipeline)
    assert await pipeline.repo.pending_assignments() == []
    after = (await client.get(ORDERS, headers=auth("technician"))).json()[0]
    assert after["technician_id"] == str(technician_id)
    assert after["status"] == after["sla_state"] == "acknowledged"
    assert after["acknowledged_at"] == acknowledged["acknowledged_at"]
    for field in ("id", "reported_at", "issued_at", "ack_due_at"):
        assert after[field] == before[field]
    traces = await get_traces(client, str(incident_id))
    outcomes = [
        row["details"]["outcome"]
        for row in traces
        if row["event"] == "tool.assign_technician"
    ]
    assert outcomes == (["dispatch_held", "assigned"] if legacy_hold else ["assigned"])


@pytest.mark.parametrize(
    "failure",
    [
        TimeoutError(),
        ModelHTTPError(429, "test"),
        ModelHTTPError(503, "test"),
        httpx.ConnectError("synthetic connection failure"),
        UnexpectedModelBehavior("synthetic malformed output"),
    ],
)
async def test_triage_recovers_from_transient_model_error(live, photo, failure):
    client, model, _, _, _ = live
    model.mode = "P2"
    model.failures.append(failure)
    data = fields()
    response = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert response.json()["status"] == "assigned", response.text
    traces = await get_traces(client, data["incident_id"])
    details = [
        row["details"] for row in traces if row["event"] == "assessment.completed"
    ]
    assert details[0]["outcome"] == "assessed"
    assert details[0]["attempts"] == 2


@pytest.mark.parametrize(("status", "attempts"), [(401, 1), (503, 2)])
async def test_assessment_falls_back_with_bounded_attempts(
    live, photo, status, attempts
):
    client, model, _, _, _ = live
    model.failures = [ModelHTTPError(status, "test") for _ in range(3)]
    data = fields()
    response = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert response.json()["status"] == "needs_review", response.text
    traces = await get_traces(client, data["incident_id"])
    details = [
        row["details"] for row in traces if row["event"] == "assessment.completed"
    ]
    assert details == [{"outcome": "assessment_unavailable", "attempts": attempts}]


@pytest.mark.parametrize("reason", ["assessment_unavailable", "sop_unavailable"])
async def test_manager_reruns_review_after_outage(live, photo, monkeypatch, reason):
    client, model, _, technician_id, _ = live
    model.mode = "unavailable" if reason == "assessment_unavailable" else "P2"
    call = FacilityClient.call

    async def fail_search(self, name, request, result_type, *, timeout):
        if name == "search_facility_sops":
            raise ToolFailure
        return await call(self, name, request, result_type, timeout=timeout)

    data = fields()
    payload = json_report(data, photo)
    incident_id = data["incident_id"]
    reporter, manager = auth("resident"), auth("manager")
    with monkeypatch.context() as patch:
        if reason == "sop_unavailable":
            patch.setattr(FacilityClient, "call", fail_search)
        original = await client.post(REPORTS, json=payload, headers=reporter)
    assert original.json()["status"] == "needs_review"
    assert original.json()["reason"] == reason
    model.mode = "P2"
    path = f"/api/v1/incidents/{incident_id}/review"
    command = {"request_id": str(uuid4()), "action": "rerun"}
    assert (await client.post(path, json=command, headers=reporter)).status_code == 403
    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        before = snapshot["work_orders"][0]
        replies = await asyncio.gather(
            *(client.post(path, json=command, headers=manager) for _ in range(2))
        )
        assert sorted(reply.status_code for reply in replies) in (
            [200, 200],
            [200, 202],
        )
        assigned = await next_event(
            lines,
            "work_order",
            matches=lambda row: row["status"] == "assigned",
        )
        assert assigned["id"] == incident_id
        assert assigned["technician_id"] == str(technician_id)
        assert assigned["reported_at"] == before["reported_at"]
        due = datetime.fromisoformat(assigned["ack_due_at"])
        assert due == datetime.fromisoformat(before["reported_at"]) + timedelta(
            minutes=30
        )
        twin = await next_event(
            lines, "zone", matches=lambda row: row["view_state"] == "urgent"
        )
        assert twin["active_incidents"][0]["id"] == incident_id

    repeat = await client.post(path, json=command, headers=manager)
    assert repeat.json()["status"] == "assigned"
    assert repeat.json()["evidence_revision"] == original.json()["evidence_revision"]
    tampered = await client.post(
        path, json=command | {"action": "dismiss"}, headers=manager
    )
    assert tampered.status_code == 409
    assert (
        await client.post(
            REPORTS, json=payload | {"zone_confirmed": True}, headers=reporter
        )
    ).status_code == 409
    traces = await get_traces(client, incident_id)
    reviewed = [row for row in traces if row["event"] == "manager.review"]
    assert len(reviewed) == 1 and reviewed[0]["details"]["action"] == "rerun"
    assert [row["event"] for row in traces].count("tool.create_work_order") == 1
    assert any(
        row["event"] == "tool.search_facility_sops"
        and row["run_id"] == reviewed[0]["run_id"]
        for row in traces
    )


async def test_manager_dismisses_review_and_sse_removes_incident(live, photo):
    client, model, _, _, _ = live
    model.mode = "irrelevant"
    data = fields()
    payload = json_report(data, photo)
    incident_id = data["incident_id"]
    manager = auth("manager")
    result = await client.post(REPORTS, json=payload, headers=auth("resident"))
    assert result.json()["status"] == "needs_review"
    path = f"/api/v1/incidents/{incident_id}/review"
    rerun = {"request_id": str(uuid4()), "action": "rerun"}
    assert (await client.post(path, json=rerun, headers=manager)).json()[
        "status"
    ] == "needs_review"
    calls = len(model.calls)
    assert (await client.post(path, json=rerun, headers=manager)).json()[
        "status"
    ] == "needs_review"
    assert len(model.calls) == calls
    dismiss = {"request_id": str(uuid4()), "action": "dismiss"}
    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        before = await next_event(lines, "snapshot")
        assert before["work_orders"][0]["id"] == incident_id
        response = await client.post(path, json=dismiss, headers=manager)
        assert response.json()["status"] == "dismissed"
        assert response.json()["branch"] == "closed"
        after = await next_event(lines, "snapshot")
        assert after["work_orders"] == []
    assert (
        await client.post(path, json=dismiss, headers=manager)
    ).json() == response.json()
    assert (
        await client.post(
            path, json={"request_id": str(uuid4()), "action": "rerun"}, headers=manager
        )
    ).status_code == 409
    traces = await get_traces(client, incident_id)
    assert [
        row["details"]["action"] for row in traces if row["event"] == "manager.review"
    ] == ["rerun", "dismiss"]
    assert not any(row["event"] == "tool.create_work_order" for row in traces)


async def test_manager_resolves_escalated_order_and_clears_twin(live, photo):
    client, _, sessions, _, _ = live
    data = fields()
    incident_id = data["incident_id"]
    manager = auth("manager")
    initial = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert initial.json()["status"] == "assigned"
    async with sessions.begin() as session:
        await session.execute(
            update(WorkOrder)
            .where(WorkOrder.id == UUID(incident_id))
            .values(ack_due_at=datetime.now(UTC) - timedelta(seconds=1))
        )
    assert (await client.post(SWEEP, headers=auth("internal"))).json()["escalated"] == 1
    path = f"/api/v1/incidents/{incident_id}/review"
    resolve = {"request_id": str(uuid4()), "action": "resolve"}
    assert (await client.post(path, json=resolve, headers=manager)).json()[
        "status"
    ] == "resolved"
    assert (await client.post(path, json=resolve, headers=manager)).json()[
        "status"
    ] == "resolved"
    zones = (await client.get(ZONES, headers=manager)).json()["zones"]
    assert all(zone["view_state"] == "clear" for zone in zones)
    traces = await get_traces(client, incident_id)
    assert [
        row["details"]["action"] for row in traces if row["event"] == "manager.review"
    ] == ["resolve"]
    assert (await client.post(SWEEP, headers=auth("internal"))).json()["escalated"] == 0


async def test_capture_guardrails(live, photo):
    client, model, _, _, _ = live
    conflicting_gps = {"lat": GPS["lat"] + 0.1, "lng": GPS["lng"]}
    result = await client.post(
        REPORTS,
        json=json_report(fields() | {"gps": conflicting_gps}, photo),
        headers=auth("resident"),
    )
    assert result.json()["zone_confirmation_required"]
    assert result.json()["branch"] == "manager_review"
    corrupt = await client.post(
        REPORTS,
        json=json_report(fields(), b"invalid image"),
        headers=auth("resident"),
    )
    assert corrupt.json()["reason"] == "unreadable_photo"
    large = await client.post(
        REPORTS,
        data=fields(),
        files={"photo": ("large.png", b"x" * (MAX_PHOTO_BYTES + 1))},
        headers=auth("resident"),
    )
    assert large.status_code == 413
    invalid = await client.post(
        REPORTS,
        json=fields() | {"acoustic_profile": {"raw_audio": "unexpected"}},
        headers=auth("resident"),
    )
    assert invalid.status_code == 422
    assert len(model.calls) == 1


async def test_health_rejects_incorrect_mcp_token(live, db):
    _, model, _, _, settings = live
    app = create_app(
        settings.model_copy(
            update={"mcp_auth_token": SecretStr("synthetic-invalid-token")}
        ),
        engine=db,
        model=FunctionModel(model.respond),
    )
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
        response = await client.get("http://testserver/health")
    assert response.status_code == 503
    assert response.json() == {"database": True, "mcp": False}


@pytest.mark.parametrize("ack_before_rerun", [False, True])
async def test_manager_reruns_held_p1_after_sop_outage(live, photo, ack_before_rerun):
    client, model, sessions, technician_id, _ = live
    async with sessions.begin() as session:
        original_models = dict(
            (await session.execute(select(SopChunk.id, SopChunk.embedding_model)))
            .tuples()
            .all()
        )
        await session.execute(update(SopChunk).values(embedding_model="unavailable"))

    data = fields()
    incident_id = data["incident_id"]
    reporter, manager = auth("resident"), auth("manager")
    initial = await client.post(
        REPORTS, json=json_report(data, photo), headers=reporter
    )
    assert initial.status_code == 200
    assert initial.json()["status"] == "open"
    assert initial.json()["priority"] == "P1"
    assert initial.json()["branch"] == "manager_review"
    assert initial.json()["reason"] == "sop_unavailable"

    held_order = (await client.get(ORDERS, headers=manager)).json()[0]
    assert held_order["id"] == incident_id
    assert held_order["dispatch_ready"] is False
    assert held_order["technician_id"] is None
    assert held_order["issued_at"] is not None
    assert held_order["ack_due_at"] is not None
    assert held_order["assessment"]["citations"] == []

    expected_status = "assigned"
    if ack_before_rerun:
        ack = await client.post(f"{ORDERS}/{incident_id}/acknowledge", headers=manager)
        assert ack.status_code == 200
        assert ack.json()["status"] == "acknowledged"
        expected_status = "acknowledged"

    review_path = f"/api/v1/incidents/{incident_id}/review"
    assert (
        await client.post(
            review_path,
            json={"request_id": str(uuid4()), "action": "dismiss"},
            headers=manager,
        )
    ).status_code == 409
    assert (
        await client.post(
            review_path,
            json={"request_id": str(uuid4()), "action": "rerun"},
            headers=reporter,
        )
    ).status_code == 403

    async with sessions.begin() as session:
        for chunk_id, embedding_model in original_models.items():
            await session.execute(
                update(SopChunk)
                .where(SopChunk.id == chunk_id)
                .values(embedding_model=embedding_model)
            )

    command = {"request_id": str(uuid4()), "action": "rerun"}
    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        before = snapshot["work_orders"][0]
        assert not before["dispatch_ready"] and before["technician_id"] is None
        replies = await asyncio.gather(
            *(client.post(review_path, json=command, headers=manager) for _ in range(2))
        )
        assert all(reply.status_code == 200 for reply in replies)
        updated = await next_event(
            lines,
            "work_order",
            matches=lambda row: (
                row["status"] == expected_status
                and row["dispatch_ready"] is True
                and row["technician_id"] == str(technician_id)
            ),
        )
        assert updated["id"] == incident_id
        assert updated["priority"] == "P1"
        assert updated["assessment"]["reason"] == "critical_visible"
        assert len(updated["assessment"]["citations"]) >= 1
        for key in ("reported_at", "issued_at", "ack_due_at", "acknowledged_at"):
            assert updated[key] == before[key]
        zone = await next_event(
            lines,
            "zone",
            matches=lambda row: any(
                order["id"] == incident_id and order["status"] == expected_status
                for order in row["active_incidents"]
            ),
        )
        assert zone["view_state"] == "critical"

    model_calls = len(model.calls)
    replay = await client.post(review_path, json=command, headers=manager)
    assert replay.status_code == 200
    assert replay.json()["status"] == expected_status
    assert replay.json()["branch"] == "work_order"
    assert replay.json()["reason"] == "critical_visible"
    assert replay.json()["evidence_revision"] == initial.json()["evidence_revision"]
    assert len(model.calls) == model_calls

    assert (
        await client.post(
            review_path, json=command | {"action": "resolve"}, headers=manager
        )
    ).status_code == 409
    assert (
        await client.post(
            review_path,
            json={"request_id": str(uuid4()), "action": "rerun"},
            headers=manager,
        )
    ).status_code == 409

    traces = await get_traces(client, incident_id)
    events = [row["event"] for row in traces]
    assert events.count("tool.create_work_order") == 1
    assert events.count("tool.assign_technician") == 1
    assert events.count("manager.review") == 1
    assert events.count("decision.evaluated") == 2
    assert events.count("decision.approved") == 2
    review_trace = next(row for row in traces if row["event"] == "manager.review")
    assert review_trace["details"]["action"] == "rerun"
    rerun_events = {
        row["event"] for row in traces if row["run_id"] == review_trace["run_id"]
    }
    assert {
        "manager.review",
        "tool.search_facility_sops",
        "assessment.completed",
        "decision.evaluated",
        "decision.approved",
        "tool.assign_technician",
        "tool.update_digital_twin",
    } <= rerun_events


async def test_manager_rerun_rejects_held_p1_waiting_solely_on_zone_confirmation(
    live, photo
):
    client, _, _, _, _ = live
    data = fields() | {"gps": GPS | {"lat": GPS["lat"] + 0.1}}
    response = await client.post(
        REPORTS, json=json_report(data, photo), headers=auth("resident")
    )
    assert response.status_code == 200
    assert response.json()["status"] == "open"
    assert response.json()["reason"] == "zone_confirmation_required"
    assert response.json()["zone_confirmation_required"]

    review_path = f"/api/v1/incidents/{data['incident_id']}/review"
    rerun = await client.post(
        review_path,
        json={"request_id": str(uuid4()), "action": "rerun"},
        headers=auth("manager"),
    )
    assert rerun.status_code == 409
