import re
from datetime import datetime, timedelta
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from sitetwin_contracts.decisions import (
    APPROVED_DECISION_EVENT,
    RETRIEVAL_EVENT,
    SLA_ESCALATED_EVENT,
    ApprovedWorkOrderDecision,
    RetrievedSopChunks,
)
from sitetwin_contracts.mcp import (
    AssignTechnicianIn,
    AssignTechnicianOut,
    CreateWorkOrderIn,
    CreateWorkOrderOut,
    EscalateSlaIn,
    EscalateSlaOut,
    Priority,
    UpdateDigitalTwinIn,
    UpdateDigitalTwinOut,
)
from sitetwin_facility_db.models import (
    AgentTrace,
    EmailNotification,
    SopChunk,
    Technician,
    WorkOrder,
    Zone,
)
from sitetwin_facility_db.notifications import queue_report_notice
from sitetwin_mcp.errors import OperationError
from sitetwin_mcp.transactions import (
    ACTIVE_STATUSES,
    Transactions,
    require_active_run,
    utc,
)

STATE_ORDER = ("clear", "routine", "urgent", "critical", "escalated")
PRIORITY_STATES = {"P1": "critical", "P2": "urgent", "P3": "routine"}


class OrderOperations:
    def __init__(
        self, transactions: Transactions, ack_targets: dict[Priority, timedelta]
    ) -> None:
        self.transactions = transactions
        self.ack_targets = ack_targets

    async def create(self, request: CreateWorkOrderIn) -> CreateWorkOrderOut:
        async def apply(
            session: AsyncSession, zone: Zone, order: WorkOrder
        ) -> CreateWorkOrderOut:
            now = await self.transactions.now(session)
            require_active_run(order, request.run_id, now)
            decision = await _approved_decision(session, order, request.run_id)
            await _verify_grounding(session, order, request.run_id, decision)
            order.status = "open"
            order.domain = decision.domain
            order.priority = decision.priority
            order.dispatch_ready = decision.dispatch_ready
            assessment = decision.model_dump(mode="json")
            order.parts = assessment.pop("parts")
            order.assessment = {**(order.assessment or {}), **assessment}
            order.triaged_at = order.issued_at = order.updated_at = now
            order.run_lease_until = None
            order.ack_due_at = (
                utc(order.reported_at) + self.ack_targets[decision.priority]
            )
            zone.projection_dirty = True
            await queue_report_notice(session, order)
            return CreateWorkOrderOut(
                work_order_id=order.id,
                zone_id=zone.id,
                status="open",
                priority=decision.priority,
                domain=decision.domain,
                sop_chunk_ids=decision.sop_chunk_ids,
                dispatch_ready=decision.dispatch_ready,
                ack_due_at=order.ack_due_at,
            )

        return await self.transactions.command(
            "create_work_order", request, CreateWorkOrderOut, apply
        )

    async def assign(self, request: AssignTechnicianIn) -> AssignTechnicianOut:
        async def apply(
            session: AsyncSession, zone: Zone, order: WorkOrder
        ) -> AssignTechnicianOut:
            if (
                order.issued_at is not None
                and order.status in ACTIVE_STATUSES
                and order.technician_id
            ):
                outcome = "already_assigned"
                technician_id = order.technician_id
            elif (
                order.issued_at is None
                or order.status not in ("open", "acknowledged")
                or not order.dispatch_ready
                or order.domain is None
            ):
                outcome, technician_id = "dispatch_held", None
            else:
                technician = await _least_loaded_technician(session, order)
                technician_id = technician.id if technician else None
                outcome = "no_eligible_technician"
                if technician_id is not None:
                    outcome = "assigned"
                    order.technician_id = technician_id
                    if order.status == "open":
                        order.status = "assigned"
                    order.updated_at = await self.transactions.now(session)
                    technician.last_assigned_at = order.updated_at
                    zone.projection_dirty = True
                    session.add(
                        EmailNotification(
                            incident_id=order.id, run_id=order.run_id, kind="assignment"
                        )
                    )
            return AssignTechnicianOut(
                work_order_id=order.id, outcome=outcome, technician_id=technician_id
            )

        return await self.transactions.command(
            "assign_technician", request, AssignTechnicianOut, apply
        )

    async def project(self, request: UpdateDigitalTwinIn) -> UpdateDigitalTwinOut:
        async def apply(
            session: AsyncSession, zone: Zone, order: WorkOrder
        ) -> UpdateDigitalTwinOut:
            active = (
                await session.execute(
                    select(WorkOrder.id, WorkOrder.priority, WorkOrder.escalated_at)
                    .where(
                        WorkOrder.zone_id == zone.id,
                        WorkOrder.facility_id == zone.facility_id,
                        WorkOrder.issued_at.is_not(None),
                        WorkOrder.status.in_(ACTIVE_STATUSES),
                    )
                    .order_by(WorkOrder.id)
                )
            ).all()
            state = max(
                (
                    "escalated" if at else PRIORITY_STATES[priority]
                    for _, priority, at in active
                ),
                key=STATE_ORDER.index,
                default="clear",
            )
            incident_ids = [str(id_) for id_, _, _ in active]
            changed = zone.view_state != state
            if changed:
                zone.view_state = state
                zone.view_version += 1
            if (
                changed
                or zone.active_incident_ids != incident_ids
                or zone.projection_dirty
            ):
                zone.updated_at = await self.transactions.now(session)
            zone.active_incident_ids = incident_ids
            zone.projection_dirty = False
            return UpdateDigitalTwinOut(
                zone_id=zone.id, state=state, version=zone.view_version, changed=changed
            )

        return await self.transactions.command(
            "update_digital_twin", request, UpdateDigitalTwinOut, apply
        )

    async def escalate(self, request: EscalateSlaIn) -> EscalateSlaOut:
        async def apply(
            session: AsyncSession, zone: Zone, order: WorkOrder
        ) -> EscalateSlaOut:
            now = await self.transactions.now(session)
            outcome = _escalation_outcome(order, now)
            escalated_at = None
            if outcome == "already_escalated":
                escalated_at = utc(order.escalated_at)
            elif outcome == "escalated":
                escalated_at = order.escalated_at = order.updated_at = now
                zone.projection_dirty = True
                session.add(
                    EmailNotification(
                        incident_id=order.id, run_id=order.run_id, kind="sla_escalation"
                    )
                )
                session.add(
                    AgentTrace(
                        incident_id=order.id,
                        run_id=order.run_id,
                        event=SLA_ESCALATED_EVENT,
                        details={"escalated_at": now.isoformat()},
                    )
                )
            return EscalateSlaOut(
                work_order_id=order.id, outcome=outcome, escalated_at=escalated_at
            )

        return await self.transactions.command(
            "escalate_sla", request, EscalateSlaOut, apply
        )


async def _least_loaded_technician(
    session: AsyncSession, order: WorkOrder
) -> Technician | None:
    # Lock the eligible roster in ID order so adjacent dispatches across zones
    # observe the same sequence. Count in a new statement after any lock wait.
    roster = (
        await session.scalars(
            select(Technician)
            .where(
                Technician.facility_id == order.facility_id,
                Technician.trade == order.domain,
                Technician.active.is_(True),
                Technician.on_duty.is_(True),
            )
            .order_by(Technician.id)
            .with_for_update()
        )
    ).all()
    if not roster:
        return None
    loads = dict(
        (
            await session.execute(
                select(WorkOrder.technician_id, func.count())
                .where(
                    WorkOrder.facility_id == order.facility_id,
                    WorkOrder.technician_id.in_([tech.id for tech in roster]),
                    WorkOrder.issued_at.is_not(None),
                    WorkOrder.status.in_(ACTIVE_STATUSES),
                )
                .group_by(WorkOrder.technician_id)
            )
        )
        .tuples()
        .all()
    )
    return min(
        roster,
        key=lambda tech: (
            loads.get(tech.id, 0),
            tech.last_assigned_at is not None,
            tech.last_assigned_at,
            tech.id,
        ),
    )


def _escalation_outcome(order: WorkOrder, now: datetime) -> str:
    if order.issued_at is None or order.status not in ACTIVE_STATUSES:
        return "closed"
    if order.priority != "P1":
        return "not_p1"
    if order.escalated_at is not None:
        return "already_escalated"
    if order.acknowledged_at is not None or order.status == "acknowledged":
        return "acknowledged"
    if now < utc(order.ack_due_at):
        return "not_due"
    return "escalated"


async def _approved_decision(
    session: AsyncSession, order: WorkOrder, run_id: UUID
) -> ApprovedWorkOrderDecision:
    details = await session.scalar(
        select(AgentTrace.details)
        .where(
            AgentTrace.incident_id == order.id,
            AgentTrace.run_id == run_id,
            AgentTrace.event == APPROVED_DECISION_EVENT,
        )
        .order_by(AgentTrace.id.desc())
        .limit(1)
    )
    if details is None:
        raise OperationError("FORBIDDEN")
    try:
        decision = ApprovedWorkOrderDecision.model_validate(details)
    except ValidationError:
        raise OperationError("FORBIDDEN") from None
    if decision.evidence_revision != order.evidence_revision:
        raise OperationError("CONFLICT")
    return decision


async def _verify_grounding(
    session: AsyncSession,
    order: WorkOrder,
    run_id: UUID,
    decision: ApprovedWorkOrderDecision,
) -> None:
    approved_ids = set(decision.sop_chunk_ids)
    if not decision.parts and decision.part_disposition != "verify_on_site":
        raise OperationError("FORBIDDEN")
    if not approved_ids:
        if (
            decision.priority == "P1"
            and not decision.dispatch_ready
            and not decision.parts
        ):
            return
        raise OperationError("FORBIDDEN")
    if decision.domain is None or len(approved_ids) != len(decision.sop_chunk_ids):
        raise OperationError("FORBIDDEN")
    receipts = await session.scalars(
        select(AgentTrace.details).where(
            AgentTrace.incident_id == order.id,
            AgentTrace.run_id == run_id,
            AgentTrace.event == RETRIEVAL_EVENT,
        )
    )
    retrieved_ids = set()
    for details in receipts:
        retrieval = RetrievedSopChunks.model_validate(details)
        if retrieval.evidence_revision == order.evidence_revision:
            retrieved_ids.update(retrieval.chunk_ids)
    if not approved_ids <= retrieved_ids:
        raise OperationError("FORBIDDEN")

    chunks = dict(
        (
            await session.execute(
                select(SopChunk.id, SopChunk.body).where(
                    SopChunk.id.in_(approved_ids),
                    SopChunk.domain == decision.domain,
                    or_(
                        SopChunk.facility_id.is_(None),
                        SopChunk.facility_id == order.facility_id,
                    ),
                )
            )
        )
        .tuples()
        .all()
    )
    if chunks.keys() != approved_ids:
        raise OperationError("FORBIDDEN")
    for part in decision.parts:
        if part.evidence_chunk_id not in chunks:
            raise OperationError("FORBIDDEN")
        if part.part_number is not None:
            token = rf"(?<![\w-]){re.escape(part.part_number)}(?![\w-])"
            if not re.search(token, chunks[part.evidence_chunk_id]):
                raise OperationError("FORBIDDEN")
