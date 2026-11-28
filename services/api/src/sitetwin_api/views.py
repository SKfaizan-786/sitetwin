import asyncio
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import and_, select

from sitetwin_api.assessment import DecisionSummary
from sitetwin_api.repository import ACTIVE_STATUSES, MissingRecord, Repository, utc
from sitetwin_contracts.decisions import ApprovedPart
from sitetwin_contracts.mcp import Domain, Priority, ZoneState
from sitetwin_facility_db.models import AgentTrace, WorkOrder, Zone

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
    zone_id: UUID
    zone_confirmation_required: bool
    domain: Domain | None
    technician_id: UUID | None
    reported_at: datetime
    issued_at: datetime | None
    updated_at: datetime
    dispatch_ready: bool
    immediate_danger: str | None
    assessment: DecisionSummary | None
    parts: list[ApprovedPart]
    part_disposition: Literal["supported", "verify_on_site"] | None

    @classmethod
    def from_order(cls, order: WorkOrder, now: datetime) -> "OrderView":
        assessment = order.assessment or {}
        return super().from_order(
            order,
            now,
            zone_id=order.zone_id,
            zone_confirmation_required=zone_confirmation_required(order),
            domain=order.domain,
            technician_id=order.technician_id,
            dispatch_ready=order.dispatch_ready,
            immediate_danger=order.evidence.get("immediate_danger"),
            reported_at=utc(order.reported_at),
            updated_at=utc(order.updated_at),
            issued_at=utc(order.issued_at) if order.issued_at else None,
            assessment=assessment.get("summary"),
            parts=order.parts,
            part_disposition=assessment.get("part_disposition"),
        )


class ZoneView(BaseModel):
    id: UUID
    building_code: str
    floor_code: str
    zone_code: str
    label: str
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


class ReadViews:
    def __init__(self, repo: Repository) -> None:
        self.repo = repo

    async def snapshot(self, *, include_orders: bool = True) -> Snapshot:
        statuses = (
            WorkOrder.status.not_in(("resolved", "dismissed"))
            if include_orders
            else and_(
                WorkOrder.issued_at.is_not(None), WorkOrder.status.in_(ACTIVE_STATUSES)
            )
        )
        async with self.repo.sessions() as session:
            now = await self.repo.now(session)
            rows = await session.execute(
                select(Zone, WorkOrder)
                .outerjoin(
                    WorkOrder,
                    and_(Zone.id == WorkOrder.zone_id, statuses),
                )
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

    async def report(self, incident_id: UUID) -> ReportView:
        async with self.repo.sessions() as session:
            order = await session.get(WorkOrder, incident_id)
            if order is None:
                raise MissingRecord
            return ReportView.from_order(order)

    async def orders(
        self, technician_id: UUID | None, limit: int, offset: int
    ) -> list[OrderView]:
        query = (
            select(WorkOrder)
            .order_by(WorkOrder.reported_at.desc(), WorkOrder.id)
            .limit(limit)
            .offset(offset)
        )
        if technician_id:
            query = query.where(WorkOrder.technician_id == technician_id)
        async with self.repo.sessions() as session:
            now = await self.repo.now(session)
            return [
                OrderView.from_order(order, now)
                for order in await session.scalars(query)
            ]

    async def traces(self, incident_id: UUID) -> list[TraceView]:
        async with self.repo.sessions() as session:
            if await session.get(WorkOrder, incident_id) is None:
                raise MissingRecord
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

    async def stream(self, interval: float) -> AsyncIterator[str]:
        snapshot = await self.snapshot()
        yield event("snapshot", snapshot)
        zones, orders = by_id(snapshot)
        elapsed = 0.0
        while True:
            await asyncio.sleep(interval)
            snapshot = await self.snapshot()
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


def by_id(snapshot: Snapshot) -> tuple[dict[UUID, ZoneView], dict[UUID, OrderView]]:
    return (
        {zone.id: zone for zone in snapshot.zones},
        {order.id: order for order in snapshot.work_orders},
    )


def event(name: str, payload: BaseModel) -> str:
    return f"event: {name}\ndata: {payload.model_dump_json()}\n\n"
