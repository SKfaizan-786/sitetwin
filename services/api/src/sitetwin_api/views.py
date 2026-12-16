import asyncio
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from anyio import CancelScope
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select

from sitetwin_api.assessment import Citation, DecisionSummary
from sitetwin_api.intake import AcousticProfile
from sitetwin_api.repository import (
    ACTIVE_STATUSES,
    MANUAL_ASSIGNMENT_EVENT,
    REVIEW_EVENT,
    MissingRecord,
    Repository,
    can_simulate_sla_breach,
    eligible_technicians,
    utc,
)
from sitetwin_api.settings import Principal
from sitetwin_contracts.decisions import SLA_ESCALATED_EVENT, ApprovedPart
from sitetwin_contracts.mcp import Domain, Priority, ZoneState
from sitetwin_facility_db.models import (
    DEMO_FACILITY_ID,
    AgentTrace,
    SopChunk,
    Technician,
    User,
    WorkOrder,
    Zone,
)

Status = Literal[
    "reported",
    "needs_retake",
    "needs_review",
    "open",
    "assigned",
    "acknowledged",
    "resolved",
    "dismissed",
]


def zone_confirmation_required(order: WorkOrder) -> bool:
    return order.evidence.get("gps_status") == "mismatch" and not order.evidence.get(
        "zone_confirmed"
    )


class ReportView(BaseModel):
    incident_id: UUID
    evidence_revision: int
    status: Status
    priority: Priority | None
    branch: Literal[
        "processing", "needs_retake", "manager_review", "work_order", "closed"
    ]
    reason: str | None
    zone_confirmation_required: bool

    @classmethod
    def from_order(cls, order: WorkOrder) -> "ReportView":
        summary = (order.assessment or {}).get("summary", {})
        if order.status in ("resolved", "dismissed"):
            branch = "closed"
        elif order.status == "needs_retake":
            branch = "needs_retake"
        elif order.status == "needs_review" or (
            order.issued_at and not order.technician_id
        ):
            branch = "manager_review"
        elif order.issued_at:
            branch = "work_order"
        else:
            branch = "processing"
        return cls(
            incident_id=order.id,
            evidence_revision=order.evidence_revision,
            status=order.status,
            priority=order.priority,
            branch=branch,
            reason=summary.get("reason"),
            zone_confirmation_required=zone_confirmation_required(order),
        )


class IncidentView(BaseModel):
    id: UUID
    status: Status
    priority: Priority | None
    ack_due_at: datetime | None
    acknowledged_at: datetime | None
    escalated_at: datetime | None
    sla_state: Literal[
        "inactive", "awaiting_ack", "overdue", "acknowledged", "escalated"
    ]

    @classmethod
    def from_order(cls, order: WorkOrder, now: datetime, **extra) -> "IncidentView":
        due = utc(order.ack_due_at) if order.ack_due_at else None
        acknowledged = utc(order.acknowledged_at) if order.acknowledged_at else None
        escalated = utc(order.escalated_at) if order.escalated_at else None
        if not due or order.status not in ACTIVE_STATUSES:
            sla_state = "inactive"
        elif escalated:
            sla_state = "escalated"
        elif acknowledged:
            sla_state = "acknowledged"
        else:
            sla_state = "overdue" if due <= now else "awaiting_ack"
        return cls(
            id=order.id,
            status=order.status,
            priority=order.priority,
            ack_due_at=due,
            acknowledged_at=acknowledged,
            escalated_at=escalated,
            sla_state=sla_state,
            **extra,
        )


class OrderView(IncidentView):
    display_code: str
    zone_id: UUID
    zone_confirmation_required: bool
    domain: Domain | None
    technician_id: UUID | None
    reported_at: datetime
    issued_at: datetime | None
    updated_at: datetime
    repair_completed_at: datetime | None
    repair_note: str | None
    dispatch_ready: bool
    immediate_danger: str | None
    assessment: DecisionSummary | None
    parts: list[ApprovedPart]
    part_disposition: Literal["supported", "verify_on_site"] | None

    @classmethod
    def from_order(cls, order: WorkOrder, now: datetime, **extra) -> Self:
        assessment = order.assessment or {}
        return super().from_order(
            order,
            now,
            display_code=f"WO-{order.id.hex[:8].upper()}",
            zone_id=order.zone_id,
            zone_confirmation_required=zone_confirmation_required(order),
            domain=order.domain,
            technician_id=order.technician_id,
            dispatch_ready=order.dispatch_ready,
            immediate_danger=order.evidence.get("immediate_danger"),
            reported_at=utc(order.reported_at),
            updated_at=utc(order.updated_at),
            issued_at=utc(order.issued_at) if order.issued_at else None,
            repair_completed_at=utc(order.repair_completed_at)
            if order.repair_completed_at
            else None,
            repair_note=order.repair_note,
            assessment=assessment.get("summary"),
            parts=order.parts,
            part_disposition=assessment.get("part_disposition"),
            **extra,
        )


class AssignedTechnician(BaseModel):
    name: str
    trade: Domain


class TechnicianOption(BaseModel):
    id: UUID
    display_name: str
    trade: Domain
    on_duty: bool


class GroundedSop(Citation):
    title: str
    safety: list[str]
    common_spares: list[str]
    excerpt: str

    @classmethod
    def from_chunk(cls, citation: Citation, chunk: SopChunk) -> Self:
        lines = chunk.body.splitlines()
        prefix = f"## {citation.citation_id} — "
        return cls(
            **citation.model_dump(),
            title=next(
                (
                    line.removeprefix(prefix).strip()
                    for line in lines
                    if line.startswith(prefix)
                ),
                citation.citation_id,
            ),
            safety=[
                line.removeprefix("- Safety: ").strip()
                for line in lines
                if line.startswith("- Safety: ")
            ],
            common_spares=[
                line.removeprefix("- Common spares: ").strip()
                for line in lines
                if line.startswith("- Common spares: ")
            ],
            excerpt=chunk.body,
        )


class LocationView(BaseModel):
    id: UUID
    building_code: str
    floor_code: str
    zone_code: str
    label: str


class ReporterIncident(BaseModel):
    incident_id: UUID
    location: LocationView
    reported_at: datetime
    status: Literal[
        "reported", "assigned", "acknowledged", "repair_complete", "resolved", "closed"
    ]


class OrderDetailView(OrderView):
    reporter_note: str | None = None
    location: LocationView | None = None
    technician: AssignedTechnician | None
    grounded_sops: list[GroundedSop]
    acoustic_profile: AcousticProfile | None
    model_name: str | None
    has_photo_thumbnail: bool
    can_simulate_sla_breach: bool


def visible_order(order: WorkOrder | None, principal: Principal) -> WorkOrder:
    if (
        order is None
        or order.facility_id != principal.facility_id
        or (
            principal.role == "technician"
            and order.technician_id != UUID(principal.subject)
        )
        or (
            principal.role in ("resident", "guard")
            and order.reporter_ref != principal.subject
        )
    ):
        raise MissingRecord
    return order


def photo_key(order: WorkOrder) -> UUID | None:
    return UUID(key) if (key := order.evidence.get("photo_key")) else None


StepState = Literal["waiting", "active", "complete", "skipped", "failed"]


class TriageProgress(BaseModel):
    report: ReportView
    sensors: StepState
    sops: StepState
    work_order: StepState
    twin: StepState
    finished: bool


class ZoneView(LocationView):
    svg_element_id: str
    view_state: ZoneState
    view_version: int
    updated_at: datetime
    active_incidents: list[IncidentView] = Field(default_factory=list)


class ZoneList(BaseModel):
    server_time: datetime
    zones: list[ZoneView]


class Snapshot(ZoneList):
    work_orders: list[OrderView]


class TraceView(BaseModel):
    id: int
    incident_id: UUID
    run_id: UUID | None
    event: str
    tool_name: str | None
    idempotency_key: UUID | None
    details: dict
    created_at: datetime


class ActivityItem(BaseModel):
    id: int
    order_id: UUID
    zone_id: UUID
    message: str
    created_at: datetime


class ActivityFeed(BaseModel):
    items: list[ActivityItem]


ACTIVITY_MESSAGES = {
    "tool.create_work_order": "Work order issued via MCP",
    "tool.assign_technician": "Technician dispatched via MCP",
    MANUAL_ASSIGNMENT_EVENT: "Technician assigned by manager",
    "order.acknowledged": "Work order acknowledged",
    "order.repair_completed": "Repair ready for verification",
    SLA_ESCALATED_EVENT: "SLA escalated",
    REVIEW_EVENT: "Work order resolved",
}


class ReadViews:
    async def locations(self, facility_id: UUID) -> list[LocationView]:
        query = (
            select(
                Zone.id, Zone.building_code, Zone.floor_code, Zone.zone_code, Zone.label
            )
            .where(Zone.facility_id == facility_id)
            .order_by(Zone.building_code, Zone.floor_code, Zone.label, Zone.id)
        )
        async with self.repo.sessions() as session:
            rows = await session.execute(query)
            return [LocationView.model_validate(row) for row in rows.mappings()]

    def __init__(self, repo: Repository) -> None:
        self.repo = repo

    async def snapshot(
        self,
        facility_id: UUID,
        *,
        include_orders: bool = True,
        manager_id: UUID | None = None,
    ) -> Snapshot:
        statuses = (
            WorkOrder.status.not_in(("resolved", "dismissed"))
            if include_orders
            else and_(
                WorkOrder.issued_at.is_not(None), WorkOrder.status.in_(ACTIVE_STATUSES)
            )
        )
        async with self.repo.sessions() as session:
            if manager_id is not None:
                manager = await session.scalar(
                    select(User.id).where(
                        User.id == manager_id,
                        User.facility_id == facility_id,
                        User.role == "manager",
                    )
                )
                if manager is None:
                    raise MissingRecord
            now = await self.repo.now(session)
            rows = await session.execute(
                select(Zone, WorkOrder)
                .outerjoin(
                    WorkOrder,
                    and_(
                        Zone.id == WorkOrder.zone_id,
                        Zone.facility_id == WorkOrder.facility_id,
                        statuses,
                    ),
                )
                .where(Zone.facility_id == facility_id)
                .order_by(
                    Zone.building_code, Zone.floor_code, Zone.zone_code, WorkOrder.id
                )
            )
            zones, orders = {}, []
            for zone, order in rows:
                if zone.id not in zones:
                    zones[zone.id] = ZoneView.model_validate(zone, from_attributes=True)
                    zones[zone.id].updated_at = utc(zone.updated_at)
                if order:
                    if include_orders:
                        orders.append(OrderView.from_order(order, now))
                    if order.issued_at and order.status in ACTIVE_STATUSES:
                        zones[zone.id].active_incidents.append(
                            IncidentView.from_order(order, now)
                        )
        return Snapshot(server_time=now, zones=list(zones.values()), work_orders=orders)

    async def report(self, incident_id: UUID, principal: Principal) -> ReportView:
        async with self.repo.sessions() as session:
            order = visible_order(await session.get(WorkOrder, incident_id), principal)
            return ReportView.from_order(order)

    async def reporter_incidents(
        self, principal: Principal, limit: int, offset: int
    ) -> list[ReporterIncident]:
        # Demo report references are tracked separately by the browser.
        if principal.user_id is None:
            return []
        query = (
            select(
                WorkOrder.id,
                WorkOrder.status,
                WorkOrder.reported_at,
                WorkOrder.repair_completed_at,
                Zone,
            )
            .join(
                Zone,
                and_(
                    Zone.id == WorkOrder.zone_id,
                    Zone.facility_id == WorkOrder.facility_id,
                ),
            )
            .where(
                WorkOrder.facility_id == principal.facility_id,
                WorkOrder.reporter_ref == principal.subject,
            )
            .order_by(WorkOrder.reported_at.desc(), WorkOrder.id)
            .limit(limit)
            .offset(offset)
        )
        async with self.repo.sessions() as session:
            rows = await session.execute(query)
            return [
                ReporterIncident(
                    incident_id=incident_id,
                    location=LocationView.model_validate(zone, from_attributes=True),
                    reported_at=utc(reported_at),
                    status=reporter_status(status, repaired_at),
                )
                for incident_id, status, reported_at, repaired_at, zone in rows
            ]

    async def assignment_options(
        self, incident_id: UUID, principal: Principal
    ) -> list[TechnicianOption]:
        async with self.repo.sessions() as session:
            order = visible_order(await session.get(WorkOrder, incident_id), principal)
            rows = await session.scalars(
                eligible_technicians(order).order_by(
                    Technician.display_name, Technician.id
                )
            )
            return [
                TechnicianOption.model_validate(tech, from_attributes=True)
                for tech in rows
            ]

    async def orders(
        self, principal: Principal, limit: int, offset: int
    ) -> list[OrderView]:
        query = (
            select(WorkOrder)
            .where(WorkOrder.facility_id == principal.facility_id)
            .order_by(WorkOrder.reported_at.desc(), WorkOrder.id)
            .limit(limit)
            .offset(offset)
        )
        if principal.role == "technician":
            query = query.where(WorkOrder.technician_id == UUID(principal.subject))
        async with self.repo.sessions() as session:
            now = await self.repo.now(session)
            return [
                OrderView.from_order(order, now)
                for order in await session.scalars(query)
            ]

    async def order_detail(
        self, incident_id: UUID, principal: Principal, simulation_enabled: bool
    ) -> OrderDetailView:
        async with self.repo.sessions() as session:
            order = visible_order(await session.get(WorkOrder, incident_id), principal)
            now = await self.repo.now(session)
            location = await session.scalar(
                select(Zone).where(
                    Zone.id == order.zone_id, Zone.facility_id == principal.facility_id
                )
            )
            roster = (
                await session.scalar(
                    select(Technician).where(
                        Technician.id == order.technician_id,
                        Technician.facility_id == principal.facility_id,
                    )
                )
                if order.technician_id
                else None
            )
            summary = (order.assessment or {}).get("summary") or {}
            citations = [
                Citation.model_validate(row) for row in summary.get("citations", [])
            ]
            chunks = (
                {
                    chunk.id: chunk
                    for chunk in await session.scalars(
                        select(SopChunk).where(
                            SopChunk.id.in_(
                                [citation.chunk_id for citation in citations]
                            ),
                            or_(
                                SopChunk.facility_id.is_(None),
                                SopChunk.facility_id == principal.facility_id,
                            ),
                        )
                    )
                }
                if citations
                else {}
            )
            model = await session.scalar(
                select(AgentTrace.details)
                .where(
                    AgentTrace.incident_id == order.id,
                    AgentTrace.event == "assessment.completed",
                    AgentTrace.details["model_name"].as_string().is_not(None),
                )
                .order_by(AgentTrace.id.desc())
                .limit(1)
            )
        return OrderDetailView.from_order(
            order,
            now,
            location=LocationView.model_validate(location, from_attributes=True)
            if location
            else None,
            technician=AssignedTechnician(name=roster.display_name, trade=roster.trade)
            if roster
            else None,
            grounded_sops=[
                GroundedSop.from_chunk(citation, chunk)
                for citation in citations
                if (chunk := chunks.get(citation.chunk_id))
                and chunk.version == citation.version
                and chunk.section_anchor == citation.section_anchor
            ],
            reporter_note=order.evidence.get("reporter_note"),
            acoustic_profile=order.evidence.get("acoustic_profile"),
            model_name=model.get("model_name") if model else None,
            has_photo_thumbnail=await asyncio.to_thread(
                self.repo.photos.retained_path, photo_key(order)
            )
            is not None,
            can_simulate_sla_breach=(
                simulation_enabled
                and principal.role == "manager"
                and principal.facility_id == DEMO_FACILITY_ID
                and can_simulate_sla_breach(order)
            ),
        )

    async def thumbnail(self, incident_id: UUID, principal: Principal) -> bytes:
        async with self.repo.sessions() as session:
            order = visible_order(await session.get(WorkOrder, incident_id), principal)
        key = photo_key(order)
        if (
            key is None
            or (photo := await asyncio.to_thread(self.repo.photos.thumbnail, key))
            is None
        ):
            raise MissingRecord
        return photo

    async def progress(self, incident_id: UUID, principal: Principal) -> TriageProgress:
        async with self.repo.sessions() as session:
            order = visible_order(await session.get(WorkOrder, incident_id), principal)
            rows = await session.execute(
                select(AgentTrace.event, AgentTrace.tool_name, AgentTrace.details)
                .where(
                    AgentTrace.incident_id == incident_id,
                    AgentTrace.run_id == order.run_id,
                )
                .order_by(AgentTrace.id)
            )
            return triage_progress(order, list(rows.tuples()))

    async def traces(self, incident_id: UUID, principal: Principal) -> list[TraceView]:
        async with self.repo.sessions() as session:
            visible_order(await session.get(WorkOrder, incident_id), principal)
            traces = await session.scalars(
                select(AgentTrace)
                .where(
                    AgentTrace.incident_id == incident_id,
                )
                .order_by(AgentTrace.id)
            )
            return [
                TraceView.model_validate(row, from_attributes=True).model_copy(
                    update={"created_at": utc(row.created_at)},
                )
                for row in traces
            ]

    async def stream(
        self, interval: float, facility_id: UUID, *, manager_id: UUID | None = None
    ) -> AsyncIterator[str]:
        snapshot = await self.stream_snapshot(facility_id, manager_id)
        if snapshot is None:
            return
        yield event("snapshot", snapshot)
        zones, orders = by_id(snapshot)
        elapsed = 0.0
        while True:
            await asyncio.sleep(interval)
            snapshot = await self.stream_snapshot(facility_id, manager_id)
            if snapshot is None:
                return
            next_zones, next_orders = by_id(snapshot)
            if zones.keys() - next_zones.keys() or orders.keys() - next_orders.keys():
                yield event("snapshot", snapshot)
                elapsed = 0
            else:
                for id_, order in next_orders.items():
                    previous = orders.get(id_)
                    if previous != order:
                        yield event("work_order", order)
                        elapsed = 0
                    if order.escalated_at and (
                        not previous or not previous.escalated_at
                    ):
                        yield event("escalation", order)
                        elapsed = 0
                for id_, zone in next_zones.items():
                    if zones.get(id_) != zone:
                        yield event("zone", zone)
                        elapsed = 0
            zones, orders = next_zones, next_orders
            elapsed += interval
            if elapsed >= 15:
                yield ": keep-alive\n\n"
                elapsed = 0

    async def stream_snapshot(
        self, facility_id: UUID, manager_id: UUID | None
    ) -> Snapshot | None:
        # A disconnected client can cancel the SSE task during a database read.
        # Let the session finish closing before the stream stops.
        with CancelScope(shield=True):
            try:
                return await self.snapshot(facility_id, manager_id=manager_id)
            except MissingRecord:
                # A deleted manager must stop receiving events on existing streams.
                return None

    async def activity(self, facility_id: UUID) -> ActivityFeed:
        query = (
            select(AgentTrace, WorkOrder.zone_id)
            .join(WorkOrder, WorkOrder.id == AgentTrace.incident_id)
            .where(
                WorkOrder.facility_id == facility_id,
                or_(
                    AgentTrace.event.in_(
                        set(ACTIVITY_MESSAGES)
                        - {"tool.assign_technician", REVIEW_EVENT}
                    ),
                    AgentTrace.event == "decision.evaluated",
                    and_(
                        AgentTrace.event == "tool.assign_technician",
                        AgentTrace.details["outcome"].as_string() == "assigned",
                    ),
                    and_(
                        AgentTrace.event == REVIEW_EVENT,
                        AgentTrace.details["action"].as_string() == "resolve",
                    ),
                ),
            )
            .order_by(AgentTrace.id.desc())
            .limit(60)
        )
        items: list[ActivityItem] = []
        async with self.repo.sessions() as session:
            for trace, zone_id in await session.execute(query):
                if trace.event == "decision.evaluated":
                    reason = trace.details.get("reason", "saved").replace("_", " ")
                    if trace.details.get("branch") == "issue":
                        reason = f"{trace.details.get('proposed_priority') or 'Work order'} · {reason}"
                    message = f"Triage result · {reason}"
                elif (
                    trace.event == "order.acknowledged"
                    and trace.details.get("role") == "technician"
                ):
                    message = "Technician acknowledged"
                else:
                    message = ACTIVITY_MESSAGES[trace.event]
                if items and (
                    items[-1].zone_id,
                    items[-1].order_id,
                    items[-1].message,
                ) == (zone_id, trace.incident_id, message):
                    continue
                items.append(
                    ActivityItem(
                        id=trace.id,
                        order_id=trace.incident_id,
                        zone_id=zone_id,
                        message=message,
                        created_at=utc(trace.created_at),
                    )
                )
                if len(items) == 12:
                    break
        return ActivityFeed(items=items)


def reporter_status(status: Status, repaired_at: datetime | None):
    if status == "dismissed":
        return "closed"
    if status == "resolved":
        return "resolved"
    if repaired_at:
        return "repair_complete"
    if status in ("assigned", "acknowledged"):
        return status
    return "reported"


def triage_progress(
    order: WorkOrder, rows: list[tuple[str, str | None, dict]]
) -> TriageProgress:
    tools = {}
    events = {}
    for name, tool, details in rows:
        if tool and name in (
            "tool.requested",
            "tool.failed",
            "tool.returned",
            f"tool.{tool}",
        ):
            tools[tool] = name
        events[name] = details
    decision = events.get("decision.evaluated")
    closed = order.status in ("dismissed", "resolved", "needs_retake", "needs_review")
    skips_writes = closed and not order.issued_at
    assessment = events.get("assessment.completed")
    sensors: StepState = "active"
    if assessment:
        sensors = "complete" if assessment["outcome"] == "assessed" else "failed"
    elif decision is not None or closed:
        sensors = "skipped"

    def tool_state(tool: str) -> StepState:
        latest = tools.get(tool)
        if latest == "tool.requested":
            return "active"
        if latest == "tool.failed":
            return "failed"
        return "complete" if latest else "waiting"

    sops = tool_state("search_facility_sops")
    work_order = tool_state("create_work_order")
    if order.issued_at:
        work_order = (
            tool_state("assign_technician") if order.dispatch_ready else "complete"
        )
        if order.technician_id:
            work_order = "complete"
    elif skips_writes:
        work_order = "skipped"
    twin = tool_state("update_digital_twin")
    if skips_writes and twin == "waiting":
        twin = "skipped"
    return TriageProgress(
        report=ReportView.from_order(order),
        sensors=sensors,
        sops=sops,
        work_order=work_order,
        twin=twin,
        finished=(order.status != "reported" and twin in ("complete", "skipped"))
        or order.status in ("resolved", "dismissed"),
    )


def by_id(snapshot: Snapshot) -> tuple[dict[UUID, ZoneView], dict[UUID, OrderView]]:
    return (
        {zone.id: zone for zone in snapshot.zones},
        {order.id: order for order in snapshot.work_orders},
    )


def event(name: str, payload: BaseModel) -> str:
    return f"event: {name}\ndata: {payload.model_dump_json()}\n\n"
