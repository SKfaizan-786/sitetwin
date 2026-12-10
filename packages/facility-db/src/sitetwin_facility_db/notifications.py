from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from sitetwin_facility_db.models import EmailNotification, Technician, WorkOrder, Zone


def record_assignment(
    session: AsyncSession,
    order: WorkOrder,
    zone: Zone,
    technician: Technician,
    now: datetime,
) -> None:
    order.technician_id = technician.id
    if order.status == "open":
        order.status = "assigned"
    order.updated_at = technician.last_assigned_at = now
    zone.projection_dirty = True
    session.add(
        EmailNotification(incident_id=order.id, run_id=order.run_id, kind="assignment")
    )


async def queue_report_notice(session: AsyncSession, order: WorkOrder) -> None:
    # Callers hold the order lock. A draft subsequently issued as an order
    # still represents the same original report.
    kind = "incident_reported"
    if (
        order.reporter_role in ("resident", "guard")
        and await session.get(EmailNotification, (order.id, kind)) is None
    ):
        session.add(
            EmailNotification(incident_id=order.id, run_id=order.run_id, kind=kind)
        )
