import asyncio
import re
from collections import Counter, deque
from typing import Literal
from uuid import UUID

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from sitetwin_api.repository import Repository
from sitetwin_api.settings import Settings
from sitetwin_facility_db.models import (
    AgentTrace,
    EmailNotification,
    SopChunk,
    Technician,
    User,
    WorkOrder,
    Zone,
)

Delivery = Literal["accepted", "failed", "dry_run"]


class EmailNotifier:
    def __init__(
        self, settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.api_key = settings.resend_api_key
        self.sender = settings.resend_from_email
        self.workspace_url = str(settings.app_base_url)
        self.transport = transport
        self.dry_run: deque[dict] = deque(maxlen=100)

    async def send(
        self, recipient: str, subject: str, message: str, key: str
    ) -> Delivery:
        payload = {
            "from": self.sender,
            "to": [recipient],
            "subject": subject,
            "text": message,
        }
        if not self.api_key:
            self.dry_run.append(payload)
            return "dry_run"
        try:
            async with (
                asyncio.timeout(5),
                httpx.AsyncClient(
                    transport=self.transport,
                    trust_env=False,
                ) as client,
            ):
                response = await client.post(
                    "https://api.resend.com/emails",
                    headers={
                        "Authorization": f"Bearer {self.api_key.get_secret_value()}",
                        "Idempotency-Key": key,
                    },
                    json=payload,
                )
                return "accepted" if response.is_success else "failed"
        except (httpx.HTTPError, TimeoutError):
            return "failed"

    async def drain(self, repo: Repository) -> None:
        # Only lock the queued event. Order and zone operations never wait on Resend.
        for _ in range(20):
            async with repo.sessions.begin() as session:
                notice = await session.scalar(
                    select(EmailNotification)
                    .where(EmailNotification.completed_at.is_(None))
                    .order_by(
                        EmailNotification.created_at,
                        EmailNotification.incident_id,
                        EmailNotification.kind,
                    )
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
                if notice is None:
                    return
                order, zone = (
                    await session.execute(
                        select(WorkOrder, Zone)
                        .join(
                            Zone,
                            (Zone.id == WorkOrder.zone_id)
                            & (Zone.facility_id == WorkOrder.facility_id),
                        )
                        .where(WorkOrder.id == notice.incident_id)
                    )
                ).one()
                counts = await self.deliver(session, notice, order, zone)
                notice.completed_at = await repo.now(session)
                session.add(
                    AgentTrace(
                        incident_id=order.id,
                        run_id=notice.run_id,
                        event="notification.email",
                        details={
                            "kind": notice.kind,
                            "outcomes": counts or {"no_recipient": 1},
                        },
                    )
                )

    async def deliver(
        self,
        session: AsyncSession,
        notice: EmailNotification,
        order: WorkOrder,
        zone: Zone,
    ) -> dict[str, int]:
        code = f"WO-{order.id.hex[:8].upper()}"
        location = f"{zone.building_code} / {zone.floor_code} / {zone.label}"
        if notice.kind == "assignment":
            query = select(Technician.id, Technician.email).where(
                Technician.facility_id == order.facility_id,
                Technician.id == order.technician_id,
                Technician.email.is_not(None),
            )
            subject = f"Assigned: {code}"
        else:
            query = (
                select(User.id, User.email)
                .where(
                    User.facility_id == order.facility_id,
                    User.role == "manager",
                )
                .order_by(User.id)
            )
            subject = f"P1 SLA escalation: {code}"
        recipients = (await session.execute(query)).tuples().all()
        if not recipients:
            return {}

        message = f"{code}\nZone: {location}\nSeverity: {order.priority}\n"
        if notice.kind == "assignment":
            sops = await sop_ids(session, order)
            message += (
                f"SOP: {sops}\nOpen My Assigned Jobs to review and acknowledge:\n"
            )
        else:
            message += "The acknowledgement deadline passed. Open the Digital Twin to review and respond:\n"
        message += self.workspace_url

        counts: Counter[Delivery] = Counter()
        for recipient_id, email in recipients:
            key = f"{notice.kind}/{order.id}/{recipient_id}"
            counts[await self.send(email, subject, message, key)] += 1
        return dict(counts)


async def sop_ids(session: AsyncSession, order: WorkOrder) -> str:
    ids = [UUID(value) for value in (order.assessment or {}).get("sop_chunk_ids", [])]
    if not ids:
        return "Verify on site"
    chunks = await session.scalars(
        select(SopChunk)
        .where(
            SopChunk.id.in_(ids),
            or_(
                SopChunk.facility_id.is_(None),
                SopChunk.facility_id == order.facility_id,
            ),
        )
        .order_by(SopChunk.sop_key, SopChunk.section_anchor)
    )
    labels = []
    for chunk in chunks:
        heading = re.match(r"^## ([A-Z0-9-]+) ", chunk.body)
        labels.append(
            heading[1] if heading else f"{chunk.sop_key}#{chunk.section_anchor}"
        )
    return ", ".join(labels) or "Verify on site"
