import asyncio
import logging
import re
import smtplib
import ssl
from collections import Counter, deque
from email.message import EmailMessage
from hashlib import sha256
from typing import Literal
from uuid import UUID

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from sitetwin_api.email_templates import branded_email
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
logger = logging.getLogger(__name__)


class EmailNotifier:
    def __init__(
        self, settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.settings = settings
        self.workspace_url = str(settings.app_base_url)
        self.transport = transport
        self.dry_run: deque[dict] = deque(maxlen=100)

    async def send(
        self,
        recipient: str,
        subject: str,
        message: str,
        key: str,
        *,
        sensitive: bool = False,
        html_body: str | None = None,
    ) -> Delivery:
        settings = self.settings
        resend = (
            settings.email_provider in ("auto", "resend")
            and bool(settings.resend_api_key)
            and settings.resend_from_email.strip()
        )
        smtp = (
            settings.email_provider in ("auto", "smtp")
            and settings.smtp_host.strip()
            and settings.smtp_from_email.strip()
            and bool(settings.smtp_user) == bool(settings.smtp_password)
        )
        if resend and await self._resend(
            recipient,
            subject,
            message,
            key,
            html_body or branded_email(subject, message, self.workspace_url),
        ):
            return "accepted"
        if smtp and await self._smtp(recipient, subject, message, key):
            return "accepted"
        if sensitive:
            logger.info(
                "Account email %s", "delivery failed" if resend or smtp else "dry run"
            )
        elif not (resend or smtp):
            self.dry_run.append(
                {
                    "to": [recipient],
                    "subject": subject,
                    "text": message,
                    "from": settings.resend_from_email,
                }
            )
        return "failed" if resend or smtp else "dry_run"

    async def _resend(
        self, recipient: str, subject: str, message: str, key: str, html_body: str
    ) -> bool:
        settings = self.settings
        assert settings.resend_api_key is not None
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
                        "Authorization": f"Bearer {settings.resend_api_key.get_secret_value()}",
                        "Idempotency-Key": key,
                    },
                    json={
                        "from": settings.resend_from_email,
                        "to": [recipient],
                        "subject": subject,
                        "text": message,
                        "html": html_body,
                    },
                )
                return response.is_success
        except (httpx.HTTPError, TimeoutError):
            return False

    async def _smtp(self, recipient: str, subject: str, text: str, key: str) -> bool:
        try:
            async with asyncio.timeout(7):
                await asyncio.to_thread(self._send_smtp, recipient, subject, text, key)
                return True
        except (OSError, ValueError):
            return False

    def _send_smtp(self, recipient: str, subject: str, text: str, key: str) -> None:
        settings = self.settings
        message = EmailMessage()
        message["From"] = settings.smtp_from_email
        message["To"] = recipient
        message["Subject"] = subject
        message["Message-ID"] = f"<{sha256(key.encode()).hexdigest()}@sitetwin.local>"
        message.set_content(text)
        context = ssl.create_default_context()
        implicit_tls = settings.smtp_port == 465
        options = {"context": context} if implicit_tls else {}
        connect = smtplib.SMTP_SSL if implicit_tls else smtplib.SMTP
        with connect(
            settings.smtp_host, settings.smtp_port, timeout=5, **options
        ) as smtp:
            if not implicit_tls:
                smtp.starttls(context=context)
            if settings.smtp_user and settings.smtp_password:
                smtp.login(
                    settings.smtp_user, settings.smtp_password.get_secret_value()
                )
            smtp.send_message(message)

    async def drain(self, repo: Repository) -> None:
        # Only lock the queued event. Order and zone operations never wait on delivery.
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
        severity = order.priority or "Pending"
        status = order.status.replace("_", " ")
        rows = (("Work Order ID", code), ("Zone", location), ("Severity", severity))
        message = f"{code}\nZone: {location}\nSeverity: {severity}\n"
        link = self.workspace_url
        if notice.kind == "assignment":
            query = select(Technician.id, Technician.email).where(
                Technician.facility_id == order.facility_id,
                Technician.id == order.technician_id,
                Technician.email.is_not(None),
            )
            subject = f"Assigned: {code}"
            sops = await sop_ids(session, order)
            rows += (("SOP", sops),)
            detail = "Review and acknowledge this work order in My Assigned Jobs."
            action = "Open My Assigned Jobs"
            message += (
                f"SOP: {sops}\nOpen My Assigned Jobs to review and acknowledge:\n"
            )
        else:
            query = (
                select(User.id, User.email)
                .where(
                    User.facility_id == order.facility_id,
                    User.role == "manager",
                )
                .order_by(User.id)
            )
            if notice.kind == "incident_reported":
                subject = f"New incident report: {code}"
                detail = "A new incident is ready to review."
                action = "Open workspace"
                message += f"Status: {status}\nOpen the workspace to review:\n"
                link = self.workspace_url.rstrip("/") + "/workspace"
            elif notice.kind == "repair_completed":
                subject = f"Repair ready for verification: {code}"
                detail = "The technician marked this work order complete. Verify the repair and resolve the work order."
                action = "Review repair"
                message += f"Technician marked {code} complete — please verify and click Resolve.\n"
                link = self.workspace_url.rstrip("/") + f"/jobs/{order.id}"
            else:
                subject = f"P1 SLA escalation: {code}"
                detail = "The acknowledgement deadline passed. Review and respond to the incident."
                action = "Open Digital Twin"
                message += "The acknowledgement deadline passed. Open the Digital Twin to review and respond:\n"
        recipients = (await session.execute(query)).tuples().all()
        if not recipients:
            return {}

        message += link
        html_body = branded_email(
            subject,
            detail,
            link,
            action,
            rows=rows + (("Status", status),),
            badge=severity,
        )

        counts: Counter[Delivery] = Counter()
        for recipient_id, email in recipients:
            key = f"{notice.kind}/{order.id}/{recipient_id}"
            counts[
                await self.send(email, subject, message, key, html_body=html_body)
            ] += 1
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
