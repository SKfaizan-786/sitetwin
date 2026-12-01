import hashlib
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import TypeVar
from uuid import UUID

from sqlalchemy import BigInteger, DateTime, func, literal, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from sitetwin_contracts.mcp import Contract, WorkOrderCommand
from sitetwin_facility_db.models import AgentTrace, WorkOrder, Zone
from sitetwin_mcp.errors import OperationError

Result = TypeVar("Result", bound=Contract)
DRAFT_STATUSES = ("reported", "needs_retake", "needs_review")
ACTIVE_STATUSES = ("open", "assigned", "acknowledged")


def utc(value: datetime) -> datetime:
    # SQLite stores timestamps without an offset.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class Transactions:
    def __init__(self, engine: AsyncEngine) -> None:
        self.sessions = async_sessionmaker(engine)
        self.postgres = engine.dialect.name == "postgresql"

    @asynccontextmanager
    async def write(self) -> AsyncIterator[AsyncSession]:
        async with self.sessions.begin() as session:
            if not self.postgres:
                # SQLite has no row locks. Take its write reservation before reading.
                await session.execute(text("BEGIN IMMEDIATE"))
            yield session

    async def now(self, session: AsyncSession) -> datetime:
        if self.postgres:
            return utc(
                await session.scalar(
                    select(func.clock_timestamp(type_=DateTime(timezone=True)))
                )
            )
        value = await session.scalar(select(func.strftime("%Y-%m-%dT%H:%M:%fZ", "now")))
        return datetime.fromisoformat(value)

    async def lock_order(
        self, session: AsyncSession, order_id: UUID
    ) -> tuple[Zone, WorkOrder]:
        zone_id = await session.scalar(
            select(WorkOrder.zone_id).where(WorkOrder.id == order_id)
        )
        if zone_id is None:
            raise OperationError("NOT_FOUND")
        zone = await session.get(Zone, zone_id, with_for_update=True)
        order = await session.get(WorkOrder, order_id, with_for_update=True)
        if zone is None or order is None:
            raise OperationError("NOT_FOUND")
        if order.zone_id != zone.id or order.facility_id != zone.facility_id:
            raise OperationError("CONFLICT")
        return zone, order

    async def command(
        self,
        tool: str,
        request: WorkOrderCommand,
        result_type: type[Result],
        apply: Callable[[AsyncSession, Zone, WorkOrder], Awaitable[Result]],
    ) -> Result:
        event = f"tool.{tool}"
        request_hash = hashlib.sha256(request.model_dump_json().encode()).hexdigest()
        async with self.write() as session:
            if self.postgres:
                # Replays can target a different zone, so row locks alone cannot serialize them.
                digest = hashlib.sha256(
                    f"{event}:{request.request_id}".encode()
                ).digest()
                lock_id = int.from_bytes(digest[:8], "big", signed=True)
                await session.execute(
                    select(func.pg_advisory_xact_lock(literal(lock_id, BigInteger)))
                )
            receipt = await session.scalar(
                select(AgentTrace).where(
                    AgentTrace.event == event,
                    AgentTrace.idempotency_key == request.request_id,
                    AgentTrace.tool_name == tool,
                )
            )
            if receipt is not None:
                if receipt.request_hash != request_hash:
                    raise OperationError("CONFLICT")
                return result_type.model_validate(receipt.details)

            zone, order = await self.lock_order(session, request.work_order_id)
            result = await apply(session, zone, order)
            session.add(
                AgentTrace(
                    incident_id=order.id,
                    run_id=order.run_id,
                    event=event,
                    tool_name=tool,
                    idempotency_key=request.request_id,
                    request_hash=request_hash,
                    details=result.model_dump(mode="json"),
                )
            )
            return result


def require_active_run(
    order: WorkOrder,
    run_id: UUID,
    now: datetime,
    *,
    allow_held_p1: bool = False,
) -> None:
    eligible_state = (order.issued_at is None and order.status in DRAFT_STATUSES) or (
        allow_held_p1
        and order.issued_at is not None
        and order.status in ("open", "acknowledged")
        and order.priority == "P1"
        and not order.dispatch_ready
    )
    if (
        order.run_id != run_id
        or not eligible_state
        or order.run_lease_until is None
        or utc(order.run_lease_until) <= now
    ):
        raise OperationError("CONFLICT")
