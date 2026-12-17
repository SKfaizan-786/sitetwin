import asyncio
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import urlparse
from uuid import UUID, uuid4

import httpx
import jwt
import pytest
from pydantic_ai.models.function import FunctionModel
from sqlalchemy import func, select, update
from test_report_pipeline import (
    ORDERS,
    REPORTS,
    STREAM,
    SWEEP,
    ZONES,
    auth,
    fields,
    json_report,
    next_event,
    serve,
)
from test_report_pipeline import db as db  # noqa: PLC0414 - pytest fixture re-export
from test_report_pipeline import live as live  # noqa: PLC0414 - pytest fixture re-export
from test_report_pipeline import photo as photo  # noqa: PLC0414 - pytest fixture re-export

from sitetwin_api.auth import SESSION_AUDIENCE, SESSION_ISSUER
from sitetwin_api.intake import PhotoStore
from sitetwin_api.main import build_pipeline, create_app
from sitetwin_api.mcp_client import FacilityClient
from sitetwin_api.notifications import EmailNotifier
from sitetwin_api.repository import Repository
from sitetwin_api.worker import recover
from sitetwin_facility_db.models import (
    AgentTrace,
    EmailNotification,
    Facility,
    Technician,
    User,
    WorkOrder,
)

AUTH = "/api/v1/auth"
FACILITY = "/api/v1/facility"
PASSWORD = "synthetic test passphrase"
ZONE = {"building_code": "tower-a", "floor_code": "G", "zone_code": "pump-room"}


def account(slug):
    return {
        "name": "Synthetic Manager",
        "email": f"manager-{slug}@example.com",
        "password": PASSWORD,
        "facility_name": f"Synthetic Society {slug}",
        "facility_slug": slug,
        "address_label": "Synthetic site",
    }


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


async def signup(client, slug):
    reply = await client.post(f"{AUTH}/register", json=account(slug))
    assert reply.status_code == 201, reply.text
    data = reply.json()
    return bearer(data["access_token"]), data["user"]["facility"]


async def login(client, email):
    reply = await client.post(
        f"{AUTH}/login", json={"email": email, "password": PASSWORD}
    )
    assert reply.status_code == 200, reply.text
    return bearer(reply.json()["access_token"]), reply.json()["user"]


async def add_zone(client, manager, label, tag=ZONE):
    reply = await client.post(
        f"{FACILITY}/zones", headers=manager, json=tag | {"label": label}
    )
    assert reply.status_code == 201, reply.text
    return reply.json()


async def add_tech(client, manager, slug, trade="electrical_motor"):
    email = f"tech-{slug}@example.com"
    reply = await client.post(
        f"{FACILITY}/technicians",
        headers=manager,
        json={
            "name": "Synthetic Technician",
            "email": email,
            "trade": trade,
            "password": PASSWORD,
        },
    )
    assert reply.status_code == 201, reply.text
    tech = reply.json()
    headers, profile = await login(client, email.upper())
    assert profile["role"] == "technician"
    assert profile["technician_id"] == tech["id"]
    me = await client.get(f"{AUTH}/me", headers=headers)
    assert me.json()["trade"] == tech["trade"]
    return headers, tech


async def test_auth_sessions_and_atomic_registration(live):
    client, _, sessions, _, settings = live
    headers, facility = await signup(client, "east")
    profile_reply = await client.get(f"{AUTH}/me", headers=headers)
    profile = profile_reply.json()
    assert profile["facility"] == facility
    assert profile["role"] == "manager"
    assert profile_reply.headers["cache-control"] == "no-store"
    assert (await client.get(FACILITY, headers=headers)).json() == facility
    assert (await client.get(f"{AUTH}/me", headers=auth("manager"))).json()["facility"][
        "slug"
    ] == "demo-building"
    _, signed_in = await login(client, "MANAGER-EAST@EXAMPLE.COM")
    assert signed_in == profile

    duplicate_email = account("west") | {"email": "MANAGER-EAST@EXAMPLE.COM"}
    duplicate_slug = account("east") | {"email": "different-manager@example.com"}
    for body in (duplicate_email, duplicate_slug):
        assert (await client.post(f"{AUTH}/register", json=body)).status_code == 409

    response = await client.post(
        f"{AUTH}/register", json=account("north") | {"password": "short-pass"}
    )
    assert response.status_code == 422 and "short-pass" not in response.text
    for email in ("manager-east@example.com", "unknown@example.com"):
        response = await client.post(
            f"{AUTH}/login", json={"email": email, "password": "incorrect"}
        )
        assert response.status_code == 401
        assert response.json()["detail"] == "Invalid email or password"

    async with sessions() as session:
        user = await session.get(User, UUID(profile["id"]))
        assert (
            user.password_hash.startswith("scrypt-v1:")
            and PASSWORD not in user.password_hash
        )
        assert await session.scalar(select(func.count()).select_from(Facility)) == 2

    now = datetime.now(UTC)
    claims = {
        "sub": profile["id"],
        "iat": now - timedelta(hours=2),
        "exp": now + timedelta(hours=1),
        "iss": SESSION_ISSUER,
        "aud": SESSION_AUDIENCE,
    }
    secret = settings.session_secret.get_secret_value()
    for token in (
        jwt.encode(claims, "synthetic-incorrect-session-secret", algorithm="HS256"),
        jwt.encode(
            claims | {"exp": now - timedelta(hours=1)}, secret, algorithm="HS256"
        ),
        jwt.encode(claims, "", algorithm="none"),
    ):
        assert (
            await client.get(f"{AUTH}/me", headers=bearer(token))
        ).status_code == 401
    assert (await client.get(f"{AUTH}/me")).status_code == 401
    assert (await client.post(SWEEP, headers=headers)).status_code == 403


async def test_custom_zones_and_technician_onboarding(live):
    client, _, sessions, _, _ = live
    east, _ = await signup(client, "east")
    west, _ = await signup(client, "west")
    ground = await add_zone(client, east, "East pump room")
    second_tower = await add_zone(
        client, east, "East tower B", ZONE | {"building_code": "tower-b"}
    )
    west_ground = await add_zone(client, west, "West pump room")
    assert {
        z["id"] for z in (await client.get(ZONES, headers=east)).json()["zones"]
    } == {ground["id"], second_tower["id"]}
    assert (await client.get(ZONES, headers=west)).json()["zones"] == [west_ground]
    assert (
        await client.post(
            f"{FACILITY}/zones", headers=east, json=ZONE | {"label": "Duplicate"}
        )
    ).status_code == 409
    assert (
        await client.post(
            f"{FACILITY}/zones",
            headers=east,
            json=ZONE | {"label": " ", "floor_code": "../"},
        )
    ).status_code == 422

    tech_headers, tech = await add_tech(client, east, "east")
    assert (await client.get(f"{FACILITY}/technicians", headers=east)).json() == [tech]
    assert (await client.get(f"{FACILITY}/technicians", headers=west)).json() == []
    assert (
        await client.get(f"{FACILITY}/technicians", headers=tech_headers)
    ).status_code == 403
    assert (
        await client.post(
            f"{FACILITY}/zones", headers=tech_headers, json=ZONE | {"label": "Room"}
        )
    ).status_code == 403
    update_roster = {
        "name": "Synthetic Duplicate",
        "email": tech["email"].upper(),
        "trade": tech["trade"],
        "password": PASSWORD,
    }
    assert (
        await client.post(
            f"{FACILITY}/technicians", headers=tech_headers, json=update_roster
        )
    ).status_code == 403
    assert (
        await client.post(f"{FACILITY}/technicians", headers=west, json=update_roster)
    ).status_code == 409
    async with sessions() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Technician)
                .where(Technician.email == tech["email"])
            )
            == 1
        )


async def test_delete_zone_requires_manager_and_preserves_history(live, db, photo):
    client, _, sessions, _, _ = live
    east, _ = await signup(client, "delete-east")
    west, _ = await signup(client, "delete-west")
    zone = await add_zone(client, east, "Protected")
    empty = await add_zone(client, east, "Empty", ZONE | {"zone_code": "empty"})
    tech, _ = await add_tech(client, east, "delete")
    path = f"{FACILITY}/zones/{zone['id']}"
    assert (await client.delete(path, headers=west)).status_code == 404
    assert (await client.delete(path, headers=tech)).status_code == 403
    assert (await client.delete(path, headers=auth("manager"))).status_code == 403
    report = fields() | ZONE
    assert (
        await client.post(REPORTS, headers=east, json=json_report(report, photo))
    ).status_code == 200
    assert (await client.delete(path, headers=east)).status_code == 409
    async with sessions.begin() as session:
        order = await session.get(WorkOrder, UUID(report["incident_id"]))
        assert order is not None
        order.status = "needs_review"
    reply = await client.delete(path, headers=east)
    assert reply.status_code == 409
    assert (
        reply.json()["detail"]
        == "Cannot delete a zone that has existing incident history."
    )
    empty_path = f"{FACILITY}/zones/{empty['id']}"
    assert (await client.delete(empty_path, headers=east)).status_code == 204
    assert (await client.delete(empty_path, headers=east)).status_code == 404


async def test_delete_account_verifies_password_and_revokes_sessions(live):
    client, _, sessions, _, _ = live
    manager, _ = await signup(client, "account-delete")
    tech, roster = await add_tech(client, manager, "account-delete")
    path = f"{AUTH}/me"
    second, _ = await login(client, roster["email"])
    assert (
        await client.request(
            "DELETE", path, headers=tech, json={"current_password": "wrong"}
        )
    ).status_code == 400
    assert (await client.get(path, headers=tech)).status_code == 200
    for headers, status in [(auth("resident"), 403), (manager, 409), (tech, 204)]:
        reply = await client.request(
            "DELETE", path, headers=headers, json={"current_password": PASSWORD}
        )
        assert reply.status_code == status, reply.text
        if status == 409:
            assert (
                reply.json()["detail"]
                == "Transfer management before deleting your account."
            )
    for headers in (tech, second):
        assert (await client.get(path, headers=headers)).status_code == 401
    async with sessions() as session:
        technician = await session.get(Technician, UUID(roster["id"]))
        assert (
            technician is not None
            and not technician.active
            and technician.email is None
        )
    assert (await client.get(path, headers=manager)).status_code == 200


async def test_concurrent_manager_deletions_preserve_both_accounts_and_history(
    live, photo
):
    client, _, sessions, _, _ = live
    first, facility = await signup(client, "concurrent-delete")
    other_email = "second-delete@example.com"
    async with sessions.begin() as session:
        owner = await session.scalar(
            select(User).where(User.facility_id == UUID(facility["id"]))
        )
        assert owner is not None
        session.add(
            User(
                id=uuid4(),
                facility_id=owner.facility_id,
                name="Second Manager",
                email=other_email,
                password_hash=owner.password_hash,
                role="manager",
            )
        )
    second, _ = await login(client, other_email)
    await add_zone(client, first, "History")
    for headers in (first, second):
        report = fields() | ZONE
        assert (
            await client.post(REPORTS, headers=headers, json=json_report(report, photo))
        ).status_code == 200
    async with (
        client.stream("GET", STREAM, headers=first) as first_stream,
        client.stream("GET", STREAM, headers=second) as second_stream,
    ):
        streams = (first_stream.aiter_lines(), second_stream.aiter_lines())
        for lines in streams:
            await next_event(lines, "snapshot")
        replies = await asyncio.gather(
            *(
                client.request(
                    "DELETE",
                    f"{AUTH}/me",
                    headers=headers,
                    json={"current_password": PASSWORD},
                )
                for headers in (first, second)
            )
        )
        assert [reply.status_code for reply in replies] == [409, 409]
    async with sessions() as session:
        facility_id = UUID(facility["id"])
        managers = await session.scalars(
            select(User.id).where(
                User.facility_id == facility_id, User.role == "manager"
            )
        )
        refs = await session.scalars(
            select(WorkOrder.reporter_ref).where(WorkOrder.facility_id == facility_id)
        )
        expected = sorted(str(manager) for manager in managers)
        assert len(expected) == 2
        assert sorted(refs) == expected


async def test_orders_and_sse_stay_in_the_authenticated_facility(live, photo):
    client, _, _, _, _ = live
    east, _ = await signup(client, "east")
    west, _ = await signup(client, "west")
    east_zone = await add_zone(client, east, "East pump motor")
    west_zone = await add_zone(client, west, "West pump motor")
    await add_zone(client, west, "West only", ZONE | {"building_code": "tower-west"})
    tech_east, east_roster = await add_tech(client, east, "east")
    tech_west, west_roster = await add_tech(client, west, "west")
    foreign_zone = await client.post(
        REPORTS, headers=east, json=fields() | ZONE | {"building_code": "tower-west"}
    )
    assert foreign_zone.status_code == 404

    a, b = fields() | ZONE, fields() | ZONE
    assert (
        await client.post(REPORTS, headers=west, json=json_report(b, photo))
    ).json()["status"] == "assigned"
    async with client.stream("GET", STREAM, headers=east) as stream:
        assert stream.status_code == 200
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        assert [z["id"] for z in snapshot["zones"]] == [east_zone["id"]]
        assert snapshot["work_orders"] == []
        result = await client.post(REPORTS, headers=east, json=json_report(a, photo))
        assert result.json()["status"] == "assigned", result.text
        assert (await next_event(lines, "work_order"))["id"] == a["incident_id"]
        assert (await next_event(lines, "zone"))["id"] == east_zone["id"]

    for headers, own, roster in [
        (east, a, east_roster),
        (west, b, west_roster),
        (tech_east, a, east_roster),
        (tech_west, b, west_roster),
    ]:
        orders = (await client.get(ORDERS, headers=headers)).json()
        assert [(x["id"], x["technician_id"]) for x in orders] == [
            (own["incident_id"], roster["id"])
        ]
    incident_id = b["incident_id"]
    for headers in (east, tech_east, auth("manager")):
        for action in ("detail", "thumbnail"):
            assert (
                await client.get(f"{ORDERS}/{incident_id}/{action}", headers=headers)
            ).status_code == 404
        assert (
            await client.post(f"{ORDERS}/{incident_id}/acknowledge", headers=headers)
        ).status_code == 404
    incident = f"/api/v1/incidents/{incident_id}"
    for action in ("progress", "traces"):
        assert (
            await client.get(f"{incident}/{action}", headers=east)
        ).status_code == 404
    assert (
        await client.post(f"{incident}/confirm-zone", headers=east, json=ZONE)
    ).status_code == 404
    assert (
        await client.post(
            f"{incident}/review",
            headers=east,
            json={"request_id": str(uuid4()), "action": "resolve"},
        )
    ).status_code == 404
    assert (
        await client.post(f"{ORDERS}/{incident_id}/simulate-sla-breach", headers=east)
    ).status_code == 404
    assert (await client.post(REPORTS, headers=east, json=b)).status_code == 404
    assert (
        await client.post(
            REPORTS, headers=east, json=b | {"submission_id": str(uuid4())}
        )
    ).status_code == 404
    assert (
        await client.get(f"{ORDERS}/{incident_id}/thumbnail", headers=tech_west)
    ).headers["content-type"] == "image/jpeg"
    assert (
        await client.post(f"{ORDERS}/{incident_id}/acknowledge", headers=tech_west)
    ).json()["zone_id"] == west_zone["id"]


@pytest.mark.parametrize(
    ("acknowledged", "self_join"), [(False, False), (True, False), (False, True)]
)
async def test_onboarding_recovers_prior_roster_miss(
    live, db, photo, acknowledged, self_join
):
    client, model, sessions, _, settings = live
    manager, _ = await signup(client, "east")
    await add_zone(client, manager, "East pump motor")
    data = fields() | ZONE
    incident = UUID(data["incident_id"])
    reply = await client.post(REPORTS, headers=manager, json=json_report(data, photo))
    assert reply.json()["status"] == "open", reply.text
    if acknowledged:
        reply = await client.post(f"{ORDERS}/{incident}/acknowledge", headers=manager)
        assert reply.json()["status"] == "acknowledged"

    pipeline = build_pipeline(settings, db, FacilityClient(settings))
    receipts = (
        select(AgentTrace)
        .where(
            AgentTrace.incident_id == incident,
            AgentTrace.event == "tool.assign_technician",
        )
        .order_by(AgentTrace.id)
    )
    async with sessions() as session:
        miss = (await session.scalars(receipts)).one()
        assert miss.details["outcome"] == "no_eligible_technician"
    # Demo Building already has an eligible technician in the same trade.
    assert await pipeline.repo.pending_assignments() == []

    worker_settings = settings.model_copy(update={"sla_poll_seconds": 0.05})
    notifier = EmailNotifier(worker_settings)
    app = create_app(
        worker_settings,
        engine=db,
        model=FunctionModel(model.respond),
        notifier=notifier,
    )
    async with serve(app), client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        assert snapshot["work_orders"][0]["technician_id"] is None
        if self_join:
            email = "joining-tech@example.com"
            response = await client.post(
                f"{AUTH}/join",
                json={
                    "role": "technician",
                    "name": "Synthetic Technician",
                    "trade": "electrical_motor",
                    "email": email,
                    "facility_slug": "east",
                    "password": PASSWORD,
                },
            )
            assert response.status_code == 201
            tech = {"id": response.json()["user"]["technician_id"], "email": email}
        else:
            _, tech = await add_tech(client, manager, "east")
        changed = await next_event(
            lines,
            "work_order",
            matches=lambda row: (
                row["id"] == str(incident) and row["technician_id"] == tech["id"]
            ),
        )
        assert changed["status"] == ("acknowledged" if acknowledged else "assigned")
        async with asyncio.timeout(5):
            while not notifier.dry_run:
                await asyncio.sleep(0.05)

    for _ in range(2):
        await pipeline.assign(incident, miss.run_id, roster_miss_receipt=miss.id)
        await recover(pipeline)
        await notifier.drain(pipeline.repo)
    async with sessions() as session:
        attempts = (await session.scalars(receipts)).all()
        assert [row.details["outcome"] for row in attempts] == [
            "no_eligible_technician",
            "assigned",
        ]
        assert attempts[0].idempotency_key != attempts[1].idempotency_key
        email = (
            await session.scalars(
                select(EmailNotification).where(
                    EmailNotification.incident_id == incident
                )
            )
        ).one()
        assert email.kind == "assignment" and email.completed_at
    assert [message["to"] for message in notifier.dry_run] == [[tech["email"]]]


@pytest.mark.parametrize("mode", ["accepted", "dry_run", "failed"])
async def test_resend_notifications_follow_committed_assignment_and_escalation(
    live, db, photo, mode
):
    client, _, sessions, _, settings = live
    east, facility = await signup(client, "east")
    await signup(client, "west")
    await add_zone(client, east, "East pump motor")
    _, tech = await add_tech(client, east, "east")
    data = fields() | ZONE
    incident = UUID(data["incident_id"])
    reply = await client.post(REPORTS, headers=east, json=json_report(data, photo))
    assert reply.json()["status"] == "assigned", reply.text

    async with sessions.begin() as session:
        first_manager = await session.scalar(
            select(User).where(User.email == "manager-east@example.com")
        )
        session.add(
            User(
                id=uuid4(),
                facility_id=UUID(facility["id"]),
                name="Second Synthetic Manager",
                email="second-manager@example.com",
                role="manager",
                password_hash=first_manager.password_hash,
            )
        )
        await session.execute(
            update(WorkOrder)
            .where(WorkOrder.id == incident)
            .values(ack_due_at=datetime.now(UTC) - timedelta(seconds=30))
        )
    assert (await client.post(SWEEP, headers=auth("internal"))).json()["escalated"] == 1
    assert (await client.post(SWEEP, headers=auth("internal"))).json()["escalated"] == 0

    payloads = []
    keys = set()

    def resend(request):
        assert mode != "dry_run"
        assert str(request.url) == "https://api.resend.com/emails"
        assert request.headers["authorization"] == "Bearer synthetic-resend-key"
        keys.add(request.headers["idempotency-key"])
        payloads.append(json.loads(request.content))
        return httpx.Response(
            503 if mode == "failed" else 200,
            json={"message": "private provider response"},
        )

    notifier = EmailNotifier(
        type(settings).model_validate(
            settings.model_dump()
            | {
                "resend_api_key": None if mode == "dry_run" else "synthetic-resend-key",
                "resend_from_email": "notify@example.com",
                "app_base_url": "https://app.example.com",
            }
        ),
        transport=httpx.MockTransport(resend),
    )
    repo = Repository(
        db, PhotoStore(settings.upload_dir, settings.photo_retention_seconds)
    )
    await notifier.drain(repo)
    await notifier.drain(repo)
    messages = list(notifier.dry_run) if mode == "dry_run" else payloads
    assert len(messages) == 3
    assignment = next(email for email in messages if email["to"] == [tech["email"]])
    assert f"WO-{incident.hex[:8].upper()}" in assignment["subject"]
    assert "East pump motor" in assignment["text"]
    assert "Severity: P1" in assignment["text"]
    assert "SOP: SOP-ELEC-01" in assignment["text"]
    assert "My Assigned Jobs" in assignment["text"]
    link = urlparse(assignment["text"].splitlines()[-1])
    assert (link.scheme, link.netloc, link.path) == ("https", "app.example.com", "/")
    assert not (link.params or link.query or link.fragment)
    if mode != "dry_run":
        assert "Work Order ID" in assignment["html"]
        assert "SOP-ELEC-01" in assignment["html"]
        assert "#FDE8E7" in assignment["html"]
        assert "Open My Assigned Jobs" in assignment["html"]
        for email in messages:
            if email["subject"].startswith("P1 SLA escalation:"):
                assert "Open Digital Twin" in email["html"]
                assert "acknowledgement deadline passed" in email["text"]
    managers = [
        email["to"][0]
        for email in messages
        if email["subject"].startswith("P1 SLA escalation:")
    ]
    assert set(managers) == {"manager-east@example.com", "second-manager@example.com"}
    assert len(keys) == (0 if mode == "dry_run" else 3)

    events = (
        await client.get(f"/api/v1/incidents/{incident}/traces", headers=east)
    ).json()
    outcomes = {
        row["details"]["kind"]: row["details"]["outcomes"]
        for row in events
        if row["event"] == "notification.email"
    }
    assert outcomes == {"assignment": {mode: 1}, "sla_escalation": {mode: 2}}
    assert "@example.com" not in json.dumps(events)
    assert "private provider response" not in json.dumps(events)


@pytest.mark.parametrize(
    ("role", "mode", "status"),
    [
        ("resident", "P1", "open"),
        ("guard", "contradictory", "needs_review"),
        ("manager", "P1", "open"),
        ("manager", "contradictory", "needs_review"),
    ],
)
async def test_report_notifications_go_to_facility_managers(
    live, db, photo, role, mode, status
):
    client, model, sessions, _, settings = live
    east, facility = await signup(client, "east")
    await signup(client, "west")
    zone_label = 'East pump motor <tag> & "fixture"'
    await add_zone(client, east, zone_label)
    async with sessions.begin() as session:
        password_hash = await session.scalar(
            select(User.password_hash).where(User.email == "manager-east@example.com")
        )
        session.add(
            User(
                id=uuid4(),
                facility_id=UUID(facility["id"]),
                name="Second Synthetic Manager",
                email="second-manager@example.com",
                role="manager",
                password_hash=password_hash,
            )
        )
    reporter = east
    if role != "manager":
        joined = await client.post(
            f"{AUTH}/join",
            json={
                "name": "Synthetic Reporter",
                "email": "reporter@example.com",
                "password": PASSWORD,
                "role": role,
                "facility_slug": "east",
            },
        )
        assert joined.status_code == 201, joined.text
        reporter = bearer(joined.json()["access_token"])

    model.mode = mode
    data = fields() | ZONE | {"reporter_note": "Private fixture reporter note"}
    payload = json_report(data, photo)
    for _ in range(2):
        result = await client.post(REPORTS, headers=reporter, json=payload)
        assert result.status_code == 200, result.text
        assert result.json()["status"] == status

    repo = Repository(
        db, PhotoStore(settings.upload_dir, settings.photo_retention_seconds)
    )
    messages = []

    def resend(request):
        messages.append(json.loads(request.content))
        return httpx.Response(200)

    notifier = EmailNotifier(
        type(settings).model_validate(
            settings.model_dump()
            | {
                "email_provider": "resend",
                "resend_api_key": "synthetic-resend-key",
                "resend_from_email": "notify@example.com",
            }
        ),
        transport=httpx.MockTransport(resend),
    )
    await notifier.drain(repo)
    if role == "manager":
        assert messages == []
        return

    code = f"WO-{UUID(data['incident_id']).hex[:8].upper()}"
    assert len(messages) == 2
    assert {email["to"][0] for email in messages} == {
        "manager-east@example.com",
        "second-manager@example.com",
    }
    for email in messages:
        assert code in email["subject"]
        assert zone_label in email["text"]
        assert zone_label not in email["html"]
        assert "East pump motor &lt;tag&gt; &amp; &quot;fixture&quot;" in email["html"]
        assert f'href="{email["text"].splitlines()[-1]}"' in email["html"]
        assert code in email["html"]
        assert f"Status: {status.replace('_', ' ')}" in email["text"]
        assert f"Severity: {'P1' if mode == 'P1' else 'Pending'}" in email["text"]
        assert email["text"].endswith("/workspace")
        assert "Private fixture reporter note" not in email["text"]

    traces_path = f"/api/v1/incidents/{data['incident_id']}/traces"
    if status == "needs_review":
        model.mode = "P1"
        rerun = await client.post(
            traces_path.replace("/traces", "/review"),
            headers=east,
            json={"action": "rerun", "request_id": str(uuid4())},
        )
        assert rerun.json()["status"] == "open", rerun.text
    await notifier.drain(repo)
    assert len(messages) == 2
    events = (await client.get(traces_path, headers=east)).json()
    assert [
        event["details"] for event in events if event["event"] == "notification.email"
    ] == [{"kind": "incident_reported", "outcomes": {"accepted": 2}}]
    assert "@example.com" not in json.dumps(events)
    assert "Private fixture reporter note" not in json.dumps(events)


@pytest.mark.parametrize("held", [False, True])
async def test_manager_manual_assignment_is_scoped_and_preserves_sla(
    live, db, photo, held
):
    client, _, sessions, _, settings = live
    manager, _ = await signup(client, "east")
    west, _ = await signup(client, "west")
    await add_zone(client, manager, "East pump room")
    trade = "plumbing" if held else "electrical_motor"
    technician, selected = await add_tech(client, manager, "selected", trade)
    _, inactive = await add_tech(client, manager, "inactive", trade)
    _, wrong_trade = await add_tech(client, manager, "wrong-trade", "civil_safety")
    _, external = await add_tech(client, west, "external", trade)
    async with sessions.begin() as session:
        (await session.get(Technician, UUID(inactive["id"]))).active = False
        (await session.get(Technician, UUID(selected["id"]))).on_duty = False

    data = fields() | ZONE
    if held:
        data["immediate_danger"] = "flooding_near_electrical"
    incident = data["incident_id"]
    reply = await client.post(REPORTS, headers=manager, json=json_report(data, photo))
    assert reply.json()["status"] == "open", reply.text
    path = f"{ORDERS}/{incident}"
    before = (await client.get(f"{path}/detail", headers=manager)).json()
    assert before["dispatch_ready"] is not held
    assert datetime.fromisoformat(before["ack_due_at"]) - datetime.fromisoformat(
        before["reported_at"]
    ) == timedelta(minutes=5)
    assert (
        await client.get(f"{path}/assignment-options", headers=west)
    ).status_code == 404
    assert (
        await client.get(f"{path}/assignment-options", headers=technician)
    ).status_code == 403
    options = (await client.get(f"{path}/assignment-options", headers=manager)).json()
    assert [row["id"] for row in options] == [selected["id"]]
    assert set(options[0]) == {"id", "display_name", "trade", "on_duty"}

    body = {"technician_id": selected["id"], "safety_cleared": held}
    for headers, expected in [
        (west, 404),
        (auth("manager"), 404),
        (auth("resident"), 403),
        (technician, 403),
    ]:
        assert (
            await client.post(f"{path}/assign", headers=headers, json=body)
        ).status_code == expected
    if held:
        assert (
            await client.post(
                f"{path}/assign", headers=manager, json=body | {"safety_cleared": False}
            )
        ).status_code == 409
    for candidate in [external, inactive, wrong_trade]:
        assert (
            await client.post(
                f"{path}/assign",
                headers=manager,
                json=body | {"technician_id": candidate["id"]},
            )
        ).status_code == 404
    first, retry = await asyncio.gather(
        *(client.post(f"{path}/assign", headers=manager, json=body) for _ in range(2))
    )
    assert first.status_code == retry.status_code == 200, first.text
    assigned = first.json()
    assert assigned == retry.json()
    assert assigned["status"] == "assigned"
    assert assigned["technician_id"] == selected["id"]
    assert assigned["ack_due_at"] == before["ack_due_at"]
    assert assigned["dispatch_ready"]
    events = (
        await client.get(f"/api/v1/incidents/{incident}/traces", headers=manager)
    ).json()
    manual = [row for row in events if row["event"] == "manager.assigned_technician"]
    assert len(manual) == 1 and manual[0]["details"]["safety_cleared"] is held
    repo = Repository(
        db, PhotoStore(settings.upload_dir, settings.photo_retention_seconds)
    )
    notifier = EmailNotifier(settings.model_copy(update={"email_provider": "dry_run"}))
    await notifier.drain(repo)
    await notifier.drain(repo)
    messages = [
        row for row in notifier.dry_run if row["subject"].startswith("Assigned:")
    ]
    assert len(messages) == 1 and messages[0]["to"] == ["tech-selected@example.com"]


async def test_assigned_technician_completion_notifies_manager_and_streams(
    live, db, photo
):
    client, _, _, _, settings = live
    manager, _ = await signup(client, "east")
    west, _ = await signup(client, "west")
    await add_zone(client, manager, "East pump motor")
    technician, _ = await add_tech(client, manager, "assigned")
    reporters = {}
    for role, facility in [
        ("resident", "east"),
        ("guard", "east"),
        ("resident", "west"),
    ]:
        joined = await client.post(
            f"{AUTH}/join",
            json={
                "name": "Synthetic Reporter",
                "email": f"{role}-{facility}@example.com",
                "password": PASSWORD,
                "role": role,
                "facility_slug": facility,
            },
        )
        assert joined.status_code == 201, joined.text
        reporters[role, facility] = bearer(joined.json()["access_token"])
    resident = reporters["resident", "east"]
    data = fields() | ZONE
    incident = data["incident_id"]
    report = await client.post(REPORTS, headers=resident, json=json_report(data, photo))
    assert report.json()["status"] == "assigned", report.text
    mine = f"{REPORTS}/mine"
    history = (await client.get(mine, headers=resident)).json()
    assert [(row["incident_id"], row["status"]) for row in history] == [
        (incident, "assigned")
    ]
    assert set(history[0]) == {"incident_id", "location", "reported_at", "status"}
    for headers in [
        reporters["guard", "east"],
        reporters["resident", "west"],
        auth("resident"),
    ]:
        assert (await client.get(mine, headers=headers)).json() == []
    assert (await client.get(mine, headers=manager)).status_code == 403
    assert (await client.get(STREAM, headers=resident)).status_code == 403
    activity_path = "/api/v1/twin/activity"
    assert (await client.get(activity_path, headers=resident)).status_code == 403
    assert (await client.get(activity_path, headers=west)).json() == {"items": []}
    other, _ = await add_tech(client, manager, "unassigned")
    cross_tenant, _ = await add_tech(client, west, "west")
    order_path = f"{ORDERS}/{incident}"
    complete = f"{order_path}/complete-work"
    review = f"/api/v1/incidents/{incident}/review"
    resolution = {"action": "resolve", "request_id": str(uuid4())}
    repair = {"repair_note": "  Replaced the damaged fitting.  "}

    for headers, status in [
        (manager, 403),
        (auth("resident"), 403),
        (other, 404),
        (cross_tenant, 404),
    ]:
        assert (
            await client.post(complete, headers=headers, json=repair)
        ).status_code == status
    assert (
        await client.post(complete, headers=technician, json=repair)
    ).status_code == 409
    assert (
        await client.post(f"{order_path}/acknowledge", headers=technician)
    ).status_code == 200
    assert (await client.get(mine, headers=resident)).json()[0][
        "status"
    ] == "acknowledged"
    assert (
        await client.post(review, headers=technician, json=resolution)
    ).status_code == 403
    for invalid in ("x" * 241, "two\nlines"):
        reply = await client.post(
            complete, headers=technician, json={"repair_note": invalid}
        )
        assert reply.status_code == 422, reply.text

    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        snapshot = await next_event(lines, "snapshot")
        assert snapshot["work_orders"][0]["repair_completed_at"] is None
        activity = (await client.get(activity_path, headers=manager)).json()["items"]
        assert any(
            row["message"] == "Technician dispatched via MCP"
            and row["order_id"] == incident
            for row in activity
        )
        first, replay = await asyncio.gather(
            client.post(complete, headers=technician, json=repair),
            client.post(complete, headers=technician, json=repair),
        )
        assert first.status_code == replay.status_code == 200, first.text
        completed = first.json()
        assert replay.json()["repair_completed_at"] == completed["repair_completed_at"]
        assert completed["status"] == "acknowledged"
        assert completed["repair_completed_at"] == completed["updated_at"]
        assert completed["repair_note"] == repair["repair_note"].strip()
        event = await next_event(
            lines, "work_order", matches=lambda item: item["id"] == incident
        )
        assert event == completed
    activity = (await client.get(activity_path, headers=manager)).json()["items"]
    assert [row["message"] for row in activity][:2] == [
        "Repair ready for verification",
        "Technician acknowledged",
    ]
    assert (await client.get(mine, headers=resident)).json()[0][
        "status"
    ] == "repair_complete"

    repo = Repository(
        db, PhotoStore(settings.upload_dir, settings.photo_retention_seconds)
    )
    notifier = EmailNotifier(settings.model_copy(update={"email_provider": "dry_run"}))
    assert not notifier.dry_run
    await notifier.drain(repo)
    await notifier.drain(repo)
    emails = [
        email
        for email in notifier.dry_run
        if email["subject"].startswith("Repair ready")
    ]
    assert len(emails) == 1
    assert emails[0]["to"] == ["manager-east@example.com"]
    assert (
        f"Technician marked {completed['display_code']} complete" in emails[0]["text"]
    )
    assert "please verify and click Resolve" in emails[0]["text"]
    assert emails[0]["text"].endswith(f"/jobs/{incident}")
    assert completed["repair_note"] not in emails[0]["text"]
    events = (
        await client.get(f"/api/v1/incidents/{incident}/traces", headers=manager)
    ).json()
    assert (
        len([event for event in events if event["event"] == "order.repair_completed"])
        == 1
    )
    assert {"kind": "repair_completed", "outcomes": {"dry_run": 1}} in [
        event["details"] for event in events if event["event"] == "notification.email"
    ]
    assert completed["repair_note"] not in json.dumps(events)

    closed = await client.post(review, headers=manager, json=resolution)
    assert closed.json()["status"] == "resolved", closed.text
    assert (await client.get(mine, headers=resident)).json()[0]["status"] == "resolved"
    assert (await client.post(complete, headers=technician)).status_code == 409


@pytest.mark.parametrize("role", ["resident", "guard", "technician"])
async def test_join_facility(live, role):
    client, *_ = live
    manager, facility = await signup(client, "east")
    body = {
        "name": "Synthetic Member",
        "email": "member@example.com",
        "password": PASSWORD,
        "role": role,
        "facility_slug": "east",
    }
    if role == "technician":
        body["trade"] = "plumbing"
    response = await client.post(f"{AUTH}/join", json=body)
    assert response.status_code == 201
    _, profile = await login(client, body["email"])
    assert profile["facility"]["id"] == facility["id"]
    assert profile["role"] == role
    roster = (await client.get(f"{FACILITY}/technicians", headers=manager)).json()
    assert [row["id"] for row in roster] == (
        [profile["technician_id"]] if role == "technician" else []
    )
    assert (
        await client.post(f"{AUTH}/join", json=body | {"role": "manager"})
    ).status_code == 422
    other, _ = await signup(client, "west")
    directory_path = f"{FACILITY}/members"
    hidden = await client.get(directory_path, headers=other)
    assert hidden.json() == {"technicians": [], "residents_and_guards": []}
    directory = (await client.get(directory_path, headers=manager)).json()
    members = directory["technicians"] + directory["residents_and_guards"]
    assert [m["email"] for m in members] == [body["email"]]
    assert "password_hash" not in members[0]
    if role == "technician":
        assert members[0]["active"] and members[0]["trade"] == "plumbing"
    else:
        assert members[0]["role"] == role and members[0]["created_at"]
    token = bearer(response.json()["access_token"])
    assert (await client.get(directory_path, headers=token)).status_code == 403


@pytest.mark.parametrize("role", ["resident", "guard"])
async def test_joined_reporter_sees_only_own_location_choices(live, role):
    client, *_ = live
    east, _ = await signup(client, "east")
    west, _ = await signup(client, "west")
    zone = await add_zone(client, east, "East pump")
    await add_zone(client, west, "West pump")
    joined = await client.post(
        f"{AUTH}/join",
        json={
            "name": "Member",
            "email": "member@example.com",
            "password": PASSWORD,
            "role": role,
            "facility_slug": "east",
        },
    )
    assert joined.status_code == 201
    headers = bearer(joined.json()["access_token"])
    locations = await client.get(f"{FACILITY}/locations", headers=headers)
    assert locations.status_code == 200
    assert locations.json() == [ZONE | {"id": zone["id"], "label": "East pump"}]
    assert (await client.get(ZONES, headers=headers)).status_code == 403


async def test_edit_display_name_requires_an_account_and_valid_name(live):
    client, _, _, _, settings = live
    headers, _ = await signup(client, "edit-profile")
    path = f"{AUTH}/me"
    body = {"name": "Updated Manager"}
    preflight = await client.options(
        path,
        headers={
            "Origin": settings.web_origins[0],
            "Access-Control-Request-Method": "PATCH",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == settings.web_origins[0]
    assert (await client.patch(path, json=body)).status_code == 401
    assert (
        await client.patch(path, headers=auth("manager"), json=body)
    ).status_code == 403
    for invalid in ("   ", " a ", "x" * 81, "Two\nLines", None):
        reply = await client.patch(path, headers=headers, json={"name": invalid})
        assert reply.status_code == 422, reply.text
    assert (await client.get(path, headers=headers)).json()[
        "name"
    ] == "Synthetic Manager"

    reply = await client.patch(
        path, headers=headers, json={"name": "  Updated Manager  "}
    )
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    assert reply.json()["name"] == "Updated Manager"
    assert (await client.get(path, headers=headers)).json() == reply.json()


async def test_edited_technician_name_updates_roster_and_assigned_work(live, photo):
    client, _, _, _, _ = live
    manager, _ = await signup(client, "edit-technician")
    await add_zone(client, manager, "Pump motor")
    technician, roster_entry = await add_tech(client, manager, "edit-technician")
    data = fields() | ZONE
    report = await client.post(REPORTS, headers=manager, json=json_report(data, photo))
    assert report.json()["status"] == "assigned", report.text

    reply = await client.patch(
        f"{AUTH}/me", headers=technician, json={"name": "New Technician"}
    )
    assert reply.status_code == 200, reply.text
    assert reply.json()["technician_id"] == roster_entry["id"]
    assert reply.json()["name"] == "New Technician"
    assert reply.json()["trade"] == roster_entry["trade"]
    roster = await client.get(f"{FACILITY}/technicians", headers=manager)
    assert roster.json() == [roster_entry | {"display_name": "New Technician"}]
    order = await client.get(f"{ORDERS}/{data['incident_id']}/detail", headers=manager)
    assert order.json()["technician"]["name"] == "New Technician"


async def test_change_password_for_quick_add_account(live):
    client, _, _, _, _ = live
    manager, _ = await signup(client, "password-test")
    headers, tech = await add_tech(client, manager, "password-test")
    path = f"{AUTH}/change-password"
    body = {
        "current_password": PASSWORD,
        "new_password": "replacement fixture password",
    }
    assert (await client.post(path, json=body)).status_code == 401
    assert (
        await client.post(
            path, headers=headers, json=body | {"current_password": "incorrect"}
        )
    ).status_code == 400
    assert (
        await client.post(path, headers=headers, json=body | {"new_password": "short"})
    ).status_code == 422
    assert (await client.post(path, headers=headers, json=body)).status_code == 204
    for password, status in [(PASSWORD, 401), (body["new_password"], 200)]:
        assert (
            await client.post(
                f"{AUTH}/login", json={"email": tech["email"], "password": password}
            )
        ).status_code == status


async def test_transfer_management(live):
    client, *_ = live
    manager, facility = await signup(client, "handoff")
    path = f"{FACILITY}/transfer-management"

    async def join(slug):
        response = await client.post(
            f"{AUTH}/join",
            json={
                "name": "Synthetic Guard",
                "role": "guard",
                "facility_slug": slug,
                "email": f"guard-{slug}@example.com",
                "password": PASSWORD,
            },
        )
        assert response.status_code == 201
        return response.json()["user"]["id"], bearer(response.json()["access_token"])

    member_id, guard = await join("handoff")
    await signup(client, "elsewhere")
    foreign_id, _ = await join("elsewhere")
    body = {"current_password": PASSWORD, "successor_id": member_id}
    async with client.stream("GET", STREAM, headers=manager) as stream:
        lines = stream.aiter_lines()
        await next_event(lines, "snapshot")
        for headers, payload, status in [
            (auth("manager"), body, 403),
            (guard, body, 403),
            (manager, body | {"current_password": "wrong"}, 400),
            (manager, body | {"successor_id": foreign_id}, 409),
            (manager, body, 204),
        ]:
            response = await client.post(path, headers=headers, json=payload)
            assert response.status_code == status, response.text
        async with asyncio.timeout(5):
            assert [line async for line in lines if line] == []
    for old in (manager, guard):
        assert (await client.get(f"{AUTH}/me", headers=old)).status_code == 401
    former, profile = await login(client, "manager-handoff@example.com")
    assert profile["role"] == "resident"
    assert (await client.get(f"{FACILITY}/members", headers=former)).status_code == 403
    new, profile = await login(client, "guard-handoff@example.com")
    assert profile["role"] == "manager" and profile["facility"] == facility
    assert (await client.get(f"{FACILITY}/members", headers=new)).status_code == 200
    response = await client.request(
        "DELETE", f"{AUTH}/me", headers=former, json={"current_password": PASSWORD}
    )
    assert response.status_code == 204
    assert (await client.get(f"{FACILITY}/members", headers=new)).status_code == 200


@pytest.mark.parametrize(
    "status", ["open", "assigned", "acknowledged", "completed", "resolved"]
)
async def test_technician_deletion_preserves_assigned_work(live, status):
    client, _, sessions, _, _ = live
    manager, facility = await signup(client, "roster-history")
    headers, roster = await add_tech(client, manager, "roster-history")
    zone = await add_zone(client, manager, "Synthetic pump room")
    order_id, tech_id = uuid4(), UUID(roster["id"])
    completed = status == "completed"
    may_delete = completed or status == "resolved"
    async with sessions.begin() as session:
        session.add(
            WorkOrder(
                id=order_id,
                facility_id=UUID(facility["id"]),
                zone_id=UUID(zone["id"]),
                technician_id=tech_id,
                status="acknowledged" if completed else status,
                repair_completed_at=datetime.now(UTC) if completed else None,
                evidence={},
                reporter_ref="synthetic-reporter",
            )
        )

    response = await client.request(
        "DELETE", f"{AUTH}/me", headers=headers, json={"current_password": PASSWORD}
    )
    assert response.status_code == (204 if may_delete else 409), response.text
    if not may_delete:
        assert response.json()["detail"] == (
            "Cannot delete account while you have active assigned work orders. "
            "Complete them or contact your facility manager first."
        )
    profile = await client.get(f"{AUTH}/me", headers=headers)
    assert profile.status_code == (401 if may_delete else 200)
    async with sessions() as session:
        technician = await session.get(Technician, tech_id)
        assert technician is not None and technician.active is not may_delete
        assert technician.email == (None if may_delete else roster["email"])
        order = await session.get(WorkOrder, order_id)
        assert order is not None and order.technician_id == tech_id
        assert order.status == ("acknowledged" if completed else status)
        assert (order.repair_completed_at is not None) == completed


async def test_my_reports_preserves_ownership_after_management_transfer(live, photo):
    client, *_ = live
    manager, _ = await signup(client, "report-handoff")
    await add_zone(client, manager, "Transfer report location")

    report = await client.post(
        REPORTS, headers=manager, json=json_report(fields() | ZONE, photo)
    )
    assert report.status_code == 200, report.text
    incident_id = report.json()["incident_id"]

    async def join(email):
        response = await client.post(
            f"{AUTH}/join",
            json={
                "name": "Synthetic Resident",
                "email": email,
                "password": PASSWORD,
                "role": "resident",
                "facility_slug": "report-handoff",
            },
        )
        assert response.status_code == 201, response.text
        data = response.json()
        return data["user"]["id"], bearer(data["access_token"])

    successor_id, _ = await join("successor@example.com")
    _, neighbor = await join("neighbor@example.com")
    transfer = await client.post(
        f"{FACILITY}/transfer-management",
        headers=manager,
        json={"successor_id": successor_id, "current_password": PASSWORD},
    )
    assert transfer.status_code == 204, transfer.text
    former_manager, profile = await login(client, "manager-report-handoff@example.com")
    assert profile["role"] == "resident"

    path = f"{REPORTS}/mine"
    own_reports = await client.get(path, headers=former_manager)
    assert own_reports.status_code == 200, own_reports.text
    assert [row["incident_id"] for row in own_reports.json()] == [incident_id]
    for headers in (neighbor, auth("resident"), auth("guard")):
        other_reports = await client.get(path, headers=headers)
        assert other_reports.status_code == 200, other_reports.text
        assert other_reports.json() == []
