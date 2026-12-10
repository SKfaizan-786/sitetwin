import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import DateTime, and_, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import aliased

from sitetwin_api.assessment import DecisionSummary
from sitetwin_api.intake import Evidence, PhotoStore, PreparedReport, ZoneTag
from sitetwin_api.settings import Principal
from sitetwin_contracts.decisions import (
    APPROVED_DECISION_EVENT,
    ApprovedWorkOrderDecision,
)
from sitetwin_facility_db.models import (
    AgentTrace,
    EmailNotification,
    Technician,
    WorkOrder,
    Zone,
)
from sitetwin_facility_db.notifications import queue_report_notice, record_assignment

INTAKE_EVENT = "intake.received"
REVIEW_EVENT = "manager.review"
MANUAL_ASSIGNMENT_EVENT = "manager.assigned_technician"
ReviewAction = Literal["rerun", "dismiss", "resolve"]
ACTIVE_STATUSES = ("open", "assigned", "acknowledged")
RUN_LEASE = timedelta(seconds=90)


class MissingRecord(Exception):
    pass


class StateConflict(Exception):
    pass


def utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _is_held_p1(order: WorkOrder) -> bool:
    return (
        order.status in ("open", "acknowledged")
        and order.priority == "P1"
        and order.issued_at is not None
        and order.dispatch_ready is False
    )


def can_simulate_sla_breach(order: WorkOrder) -> bool:
    return (
        order.priority == "P1"
        and order.issued_at is not None
        and order.status in ("open", "assigned")
        and order.ack_due_at is not None
        and order.acknowledged_at is None
        and order.escalated_at is None
    )


def _has_sop_grounding(order: WorkOrder, assessment: dict, summary: dict) -> bool:
    return bool(
        order.domain
        and assessment.get("sop_chunk_ids")
        and summary.get("citations")
        and summary.get("photo_assessment") == "usable"
    )


def eligible_technicians(order: WorkOrder):
    query = select(Technician).where(
        Technician.facility_id == order.facility_id,
        Technician.active.is_(True),
    )
    return query.where(Technician.trade == order.domain) if order.domain else query


@dataclass(frozen=True)
class Run:
    incident_id: UUID
    run_id: UUID
    revision: int
    zone_label: str
    evidence: Evidence
    issued: bool = False


@dataclass(frozen=True)
class ReleasedDispatch:
    incident_id: UUID
    run_id: UUID | None


class Repository:
    def __init__(self, engine: AsyncEngine, photos: PhotoStore) -> None:
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)
        self.postgres = engine.dialect.name == "postgresql"
        self.photos = photos

    @asynccontextmanager
    async def write(self) -> AsyncIterator[AsyncSession]:
        async with self.sessions.begin() as session:
            if not self.postgres:
                await session.execute(text("BEGIN IMMEDIATE"))
            yield session

    async def now(self, session: AsyncSession) -> datetime:
        clock = (
            func.clock_timestamp(type_=DateTime(timezone=True))
            if self.postgres
            else (func.strftime("%Y-%m-%dT%H:%M:%fZ", "now"))
        )
        value = await session.scalar(select(clock))
        return utc(
            value if isinstance(value, datetime) else datetime.fromisoformat(value)
        )

    async def ping(self) -> None:
        async with self.sessions() as session:
            await session.execute(select(1))

    async def lock_order(
        self, session: AsyncSession, incident_id: UUID, facility_id: UUID | None = None
    ) -> tuple[Zone, WorkOrder]:
        query = select(WorkOrder.zone_id).where(WorkOrder.id == incident_id)
        if facility_id is not None:
            query = query.where(WorkOrder.facility_id == facility_id)
        zone_id = await session.scalar(query)
        if zone_id is None:
            raise MissingRecord
        zone = await session.get(Zone, zone_id, with_for_update=True)
        order = await session.get(WorkOrder, incident_id, with_for_update=True)
        if order is None or zone is None:
            raise MissingRecord
        if order.zone_id != zone.id or order.facility_id != zone.facility_id:
            raise StateConflict
        return zone, order

    async def register(
        self,
        prepared: PreparedReport,
        principal: Principal,
    ) -> Run | None:
        facility_id = principal.facility_id
        fields = prepared.fields
        incident_id = fields.incident_id
        submission_id = fields.submission_id or incident_id
        async with self.write() as session:
            zone = await session.scalar(
                select(Zone)
                .where(
                    Zone.facility_id == facility_id,
                    Zone.building_code == fields.building_code,
                    Zone.floor_code == fields.floor_code,
                    Zone.zone_code == fields.zone_code,
                )
                .with_for_update()
            )
            if zone is None:
                raise MissingRecord
            now = await self.now(session)
            if fields.submission_id is None:
                insert = postgres_insert if self.postgres else sqlite_insert
                await session.execute(
                    insert(WorkOrder)
                    .values(
                        id=incident_id,
                        facility_id=facility_id,
                        zone_id=zone.id,
                        reporter_ref=principal.subject,
                        reporter_role=principal.role,
                        evidence={},
                        reported_at=now,
                        updated_at=now,
                        parts=[],
                    )
                    .on_conflict_do_nothing(index_elements=[WorkOrder.id])
                )
            order = await session.get(WorkOrder, incident_id, with_for_update=True)
            if (
                order is None
                or order.facility_id != facility_id
                or order.reporter_ref != principal.subject
            ):
                raise MissingRecord
            if order.zone_id != zone.id:
                raise StateConflict
            receipt = await session.scalar(
                select(AgentTrace).where(
                    AgentTrace.incident_id == incident_id,
                    AgentTrace.event == INTAKE_EVENT,
                    AgentTrace.idempotency_key == submission_id,
                )
            )
            if receipt:
                if receipt.request_hash != prepared.request_hash:
                    raise StateConflict
                if receipt.details["evidence_revision"] != order.evidence_revision:
                    return None
                return self.claim_locked(order, zone, now)
            if fields.submission_id is not None:
                if order.status != "needs_retake":
                    raise StateConflict
                order.evidence_revision += 1
            evidence = prepared.evidence
            if prepared.photo:
                key = await asyncio.to_thread(self.photos.put, prepared.photo)
                evidence = evidence.model_copy(update={"photo_key": key})
            order.status = "reported"
            order.assessment = None
            order.evidence = evidence.model_dump(mode="json")
            order.run_lease_until = None
            order.updated_at = now
            run = self.claim_locked(order, zone, now)
            session.add(
                AgentTrace(
                    incident_id=incident_id,
                    run_id=run.run_id,
                    event=INTAKE_EVENT,
                    idempotency_key=submission_id,
                    request_hash=prepared.request_hash,
                    details={
                        "evidence_revision": order.evidence_revision,
                        "immediate_danger": evidence.immediate_danger,
                        "photo_issue": evidence.photo_issue,
                        "has_acoustic_profile": evidence.acoustic_profile is not None,
                        "gps_status": evidence.gps_status,
                    },
                )
            )
            return run

    async def confirm_zone(
        self, incident_id: UUID, tag: ZoneTag, principal: Principal
    ) -> Run | ReleasedDispatch | None:
        async with self.write() as session:
            zone, order = await self.lock_order(
                session, incident_id, principal.facility_id
            )
            if principal.role != "manager" and order.reporter_ref != principal.subject:
                raise MissingRecord
            if tag != ZoneTag.model_validate(zone, from_attributes=True):
                raise StateConflict
            assessment = order.assessment or {}
            summary = assessment.get("summary", {})
            if order.evidence.get("gps_status") != "mismatch":
                raise StateConflict
            now = await self.now(session)
            if order.evidence.get("zone_confirmed"):
                return self.claim_locked(order, zone, now)
            held_p1 = _is_held_p1(order)
            reason = summary.get("reason")
            if not held_p1 and (
                order.status != "needs_review" or reason != "zone_confirmation_required"
            ):
                raise StateConflict

            # Keep the intake receipt immutable and let the new evidence revision
            # fence off stale runs and replays of the original capture.
            order.evidence = {**order.evidence, "zone_confirmed": True}
            order.evidence_revision += 1
            order.updated_at = now
            if held_p1 and reason != "zone_confirmation_required":
                action = None
            elif held_p1:
                # Legacy decisions may report the zone mismatch ahead of missing
                # grounding. Preserve that hold unless an approved SOP is present.
                order.dispatch_ready = _has_sop_grounding(order, assessment, summary)
                reason = (
                    "critical_visible" if order.dispatch_ready else "no_applicable_sop"
                )
                order.assessment = {
                    **assessment,
                    "dispatch_ready": order.dispatch_ready,
                    "summary": {**summary, "reason": reason},
                }
                if order.dispatch_ready:
                    zone.projection_dirty = True
                action = (
                    ReleasedDispatch(order.id, order.run_id)
                    if order.dispatch_ready
                    else None
                )
            else:
                order.status = "reported"
                order.assessment = None
                order.triaged_at = None
                action = self.claim_locked(order, zone, now)
            session.add(
                AgentTrace(
                    incident_id=incident_id,
                    run_id=order.run_id,
                    event="zone.confirmed",
                    details={
                        "zone_id": str(zone.id),
                        "role": principal.role,
                        "evidence_revision": order.evidence_revision,
                        "dispatch_released": order.dispatch_ready,
                    },
                )
            )
            return action

    async def review(
        self,
        incident_id: UUID,
        request_id: UUID,
        action: ReviewAction,
        facility_id: UUID,
    ) -> tuple[Run | None, bool]:
        async with self.write() as session:
            zone, order = await self.lock_order(session, incident_id, facility_id)
            receipt = await session.scalar(
                select(AgentTrace).where(
                    AgentTrace.incident_id == incident_id,
                    AgentTrace.event == REVIEW_EVENT,
                    AgentTrace.idempotency_key == request_id,
                )
            )
            if receipt:
                if receipt.details["action"] != action:
                    raise StateConflict
                return None, False
            assessment = order.assessment or {}
            summary = assessment.get("summary", {})
            held_p1 = _is_held_p1(order)
            zone_hold_only = bool(
                order.evidence.get("gps_status") == "mismatch"
                and not order.evidence.get("zone_confirmed")
                and _has_sop_grounding(order, assessment, summary)
            )
            if action == "resolve":
                if order.issued_at is None or order.status not in ACTIVE_STATUSES:
                    raise StateConflict
            elif action == "dismiss":
                if order.status != "needs_review" or order.issued_at is not None:
                    raise StateConflict
            else:
                draft_review = (
                    order.status == "needs_review" and order.issued_at is None
                )
                if not draft_review and (not held_p1 or zone_hold_only):
                    raise StateConflict

            now = await self.now(session)
            previous_status = order.status
            order.updated_at = now
            run = None
            if action == "rerun":
                if order.status == "needs_review":
                    order.status = "reported"
                    order.assessment = None
                    order.triaged_at = None
                order.run_lease_until = None
                run = self.claim_locked(order, zone, now, allow_issued=held_p1)
            elif action == "dismiss":
                order.status = "dismissed"
            else:
                order.status = "resolved"
                zone.projection_dirty = True
            session.add(
                AgentTrace(
                    incident_id=incident_id,
                    run_id=order.run_id,
                    event=REVIEW_EVENT,
                    idempotency_key=request_id,
                    details={
                        "action": action,
                        "role": "manager",
                        "previous_status": previous_status,
                        "evidence_revision": order.evidence_revision,
                    },
                )
            )
            return run, action == "resolve"

    @staticmethod
    def claim_locked(
        order: WorkOrder, zone: Zone, now: datetime, *, allow_issued: bool = False
    ) -> Run | None:
        if not allow_issued and order.status != "reported":
            return None
        if order.run_lease_until and utc(order.run_lease_until) > now:
            return None
        order.run_id = uuid4()
        order.run_lease_until = now + RUN_LEASE
        return Run(
            order.id,
            order.run_id,
            order.evidence_revision,
            zone.label,
            Evidence.model_validate(order.evidence),
            issued=order.issued_at is not None,
        )

    async def claim_pending(self, incident_id: UUID) -> Run | None:
        async with self.write() as session:
            zone, order = await self.lock_order(session, incident_id)
            return self.claim_locked(order, zone, await self.now(session))

    async def save_decision(
        self,
        run: Run,
        summary: DecisionSummary,
        approval: ApprovedWorkOrderDecision | None,
    ) -> bool:
        async with self.write() as session:
            zone, order = await self.lock_order(session, run.incident_id)
            now = await self.now(session)
            held_p1 = run.issued and _is_held_p1(order)
            draft = not run.issued and order.status == "reported"
            if (
                (not draft and not held_p1)
                or order.run_id != run.run_id
                or order.evidence_revision != run.revision
                or not order.run_lease_until
                or utc(order.run_lease_until) <= now
            ):
                return False
            details = summary.model_dump(mode="json")
            order.updated_at = now
            session.add(
                AgentTrace(
                    incident_id=order.id,
                    run_id=run.run_id,
                    event="decision.evaluated",
                    details=details,
                )
            )
            if held_p1:
                order.run_lease_until = None
                if approval is not None and approval.priority == "P1":
                    assessment_fields = approval.model_dump(mode="json")
                    order.parts = assessment_fields.pop("parts")
                    order.domain = approval.domain
                    order.dispatch_ready = approval.dispatch_ready
                    order.assessment = {
                        **(order.assessment or {}),
                        **assessment_fields,
                        "summary": details,
                    }
                    if order.dispatch_ready:
                        zone.projection_dirty = True
                    session.add(
                        AgentTrace(
                            incident_id=order.id,
                            run_id=run.run_id,
                            event=APPROVED_DECISION_EVENT,
                            details=approval.model_dump(mode="json"),
                        )
                    )
                else:
                    order.assessment = {
                        **(order.assessment or {}),
                        "dispatch_ready": False,
                        "summary": details,
                    }
                return True

            order.assessment = {"summary": details}
            if approval is None:
                order.status = summary.branch
                order.triaged_at = now
                order.run_lease_until = None
                if order.status == "needs_review":
                    await queue_report_notice(session, order)
            else:
                session.add(
                    AgentTrace(
                        incident_id=order.id,
                        run_id=run.run_id,
                        event=APPROVED_DECISION_EVENT,
                        details=approval.model_dump(mode="json"),
                    )
                )
            return True

    async def record_trace(
        self,
        incident_id: UUID,
        run_id: UUID | None,
        event: str,
        details: dict,
        *,
        tool: str | None = None,
    ) -> None:
        async with self.sessions.begin() as session:
            session.add(
                AgentTrace(
                    incident_id=incident_id,
                    run_id=run_id,
                    event=event,
                    tool_name=tool,
                    details=details,
                )
            )

    async def assign_manually(
        self,
        incident_id: UUID,
        principal: Principal,
        technician_id: UUID,
        *,
        safety_cleared: bool,
    ) -> WorkOrder:
        async with self.write() as session:
            zone, order = await self.lock_order(
                session, incident_id, principal.facility_id
            )
            if order.issued_at is None or order.status not in ACTIVE_STATUSES:
                raise StateConflict
            if order.technician_id == technician_id:
                return order
            if order.technician_id is not None or order.status not in (
                "open",
                "acknowledged",
            ):
                raise StateConflict
            if order.evidence.get(
                "gps_status"
            ) == "mismatch" and not order.evidence.get("zone_confirmed"):
                raise StateConflict
            held_p1 = _is_held_p1(order)
            if held_p1 and not safety_cleared:
                raise StateConflict

            query = eligible_technicians(order).where(Technician.id == technician_id)
            technician = await session.scalar(query.with_for_update())
            if technician is None:
                raise MissingRecord

            order.dispatch_ready = True
            order.run_lease_until = None
            record_assignment(session, order, zone, technician, await self.now(session))
            session.add(
                AgentTrace(
                    incident_id=order.id,
                    run_id=order.run_id,
                    event=MANUAL_ASSIGNMENT_EVENT,
                    details={
                        "role": principal.role,
                        "actor_ref": principal.subject,
                        "technician_id": str(technician_id),
                        "safety_cleared": held_p1,
                    },
                )
            )
            return order

    async def acknowledge(self, incident_id: UUID, principal: Principal) -> WorkOrder:
        async with self.write() as session:
            zone, order = await self.lock_order(
                session, incident_id, principal.facility_id
            )
            if principal.role == "technician" and order.technician_id != UUID(
                principal.subject
            ):
                raise MissingRecord
            if order.issued_at is None or order.status not in ACTIVE_STATUSES:
                raise StateConflict
            if order.acknowledged_at is None:
                now = await self.now(session)
                order.acknowledged_at = order.updated_at = now
                order.status = "acknowledged"
                zone.projection_dirty = True
                session.add(
                    AgentTrace(
                        incident_id=order.id,
                        run_id=order.run_id,
                        event="order.acknowledged",
                        details={
                            "role": principal.role,
                            "acknowledged_at": now.isoformat(),
                        },
                    )
                )
            return order

    async def complete_work(
        self, incident_id: UUID, principal: Principal, repair_note: str | None
    ) -> WorkOrder:
        async with self.write() as session:
            _, order = await self.lock_order(
                session, incident_id, principal.facility_id
            )
            if principal.role != "technician" or order.technician_id != UUID(
                principal.subject
            ):
                raise MissingRecord
            if order.status != "acknowledged":
                raise StateConflict
            if order.repair_completed_at is not None:
                if order.repair_note != repair_note:
                    raise StateConflict
                return order

            now = await self.now(session)
            order.repair_completed_at = order.updated_at = now
            order.repair_note = repair_note
            session.add_all(
                [
                    AgentTrace(
                        incident_id=order.id,
                        run_id=order.run_id,
                        event="order.repair_completed",
                        details={"repair_completed_at": now.isoformat()},
                    ),
                    EmailNotification(
                        incident_id=order.id,
                        run_id=order.run_id,
                        kind="repair_completed",
                    ),
                ]
            )
            return order

    async def backdate_demo_sla(self, incident_id: UUID, facility_id: UUID) -> None:
        async with self.write() as session:
            _, order = await self.lock_order(session, incident_id, facility_id)
            if not can_simulate_sla_breach(order):
                raise StateConflict
            now = await self.now(session)
            if order.ack_due_at and utc(order.ack_due_at) >= now:
                previous = utc(order.ack_due_at)
                order.ack_due_at = now - timedelta(seconds=1)
                order.updated_at = now
                session.add(
                    AgentTrace(
                        incident_id=order.id,
                        run_id=order.run_id,
                        event="demo.sla_breach_simulated",
                        details={
                            "previous_ack_due_at": previous.isoformat(),
                            "ack_due_at": order.ack_due_at.isoformat(),
                        },
                    )
                )

    async def due_orders(
        self, incident_id: UUID | None = None
    ) -> list[tuple[UUID, UUID | None]]:
        async with self.sessions() as session:
            now = await self.now(session)
            return (
                (
                    await session.execute(
                        select(WorkOrder.id, WorkOrder.run_id)
                        .where(
                            WorkOrder.issued_at.is_not(None),
                            WorkOrder.priority == "P1",
                            WorkOrder.status.in_(("open", "assigned")),
                            WorkOrder.ack_due_at <= now,
                            WorkOrder.escalated_at.is_(None),
                            WorkOrder.acknowledged_at.is_(None),
                        )
                        .where(WorkOrder.id == incident_id if incident_id else True)
                        .order_by(WorkOrder.ack_due_at, WorkOrder.id)
                    )
                )
                .tuples()
                .all()
            )

    async def dirty_orders(self) -> list[tuple[UUID, UUID | None]]:
        # An existing order is the MCP command's handle for recomputing a zone.
        anchor = (
            select(WorkOrder.id)
            .where(WorkOrder.zone_id == Zone.id)
            .order_by(WorkOrder.id)
            .limit(1)
            .correlate(Zone)
            .scalar_subquery()
        )
        async with self.sessions() as session:
            return (
                (
                    await session.execute(
                        select(WorkOrder.id, WorkOrder.run_id)
                        .join(Zone, WorkOrder.id == anchor)
                        .where(Zone.projection_dirty.is_(True))
                        .order_by(Zone.id)
                    )
                )
                .tuples()
                .all()
            )

    async def pending_reports(self) -> list[UUID]:
        intake_exists = (
            select(AgentTrace.id)
            .where(
                AgentTrace.incident_id == WorkOrder.id,
                AgentTrace.event == INTAKE_EVENT,
            )
            .exists()
        )
        async with self.sessions() as session:
            now = await self.now(session)
            return list(
                await session.scalars(
                    select(WorkOrder.id)
                    .where(
                        WorkOrder.status == "reported",
                        intake_exists,
                        or_(
                            WorkOrder.run_lease_until.is_(None),
                            WorkOrder.run_lease_until <= now,
                        ),
                    )
                    .order_by(WorkOrder.reported_at, WorkOrder.id)
                    .limit(4)
                )
            )

    async def pending_assignments(
        self,
    ) -> list[tuple[UUID, UUID | None, int | None, str | None]]:
        latest_attempt = (
            select(AgentTrace.id)
            .where(
                AgentTrace.incident_id == WorkOrder.id,
                AgentTrace.event == "tool.assign_technician",
            )
            .order_by(AgentTrace.id.desc())
            .limit(1)
            .correlate(WorkOrder)
            .scalar_subquery()
        )
        eligible_roster = (
            select(Technician.id)
            .where(
                Technician.facility_id == WorkOrder.facility_id,
                Technician.trade == WorkOrder.domain,
                Technician.active.is_(True),
                Technician.on_duty.is_(True),
            )
            .exists()
        )
        receipt = aliased(AgentTrace)
        outcome = receipt.details["outcome"].as_string()
        async with self.sessions() as session:
            return (
                (
                    await session.execute(
                        select(
                            WorkOrder.id,
                            WorkOrder.run_id,
                            receipt.id,
                            outcome,
                        )
                        .outerjoin(receipt, receipt.id == latest_attempt)
                        .where(
                            WorkOrder.status.in_(("open", "acknowledged")),
                            WorkOrder.issued_at.is_not(None),
                            WorkOrder.dispatch_ready.is_(True),
                            WorkOrder.technician_id.is_(None),
                            or_(
                                receipt.id.is_(None),
                                outcome == "dispatch_held",
                                and_(
                                    outcome == "no_eligible_technician", eligible_roster
                                ),
                            ),
                        )
                        .order_by(WorkOrder.reported_at, WorkOrder.id)
                    )
                )
                .tuples()
                .all()
            )
