import asyncio
import logging
from collections.abc import Awaitable, Callable
from uuid import UUID

from pydantic import BaseModel

from sitetwin_api.mcp_client import ToolFailure
from sitetwin_api.pipeline import Pipeline

logger = logging.getLogger(__name__)


class SweepResult(BaseModel):
    checked: int = 0
    escalated: int = 0
    zones_reconciled: int = 0
    failures: int = 0


async def sweep(pipeline: Pipeline, *, target: UUID | None = None) -> SweepResult:
    due = await pipeline.repo.due_orders(target)
    result = SweepResult(checked=len(due))
    for incident_id, run_id in due:
        try:
            outcome = await pipeline.escalate(incident_id, run_id)
            result.escalated += outcome.outcome == "escalated"
        except ToolFailure:
            result.failures += 1
    dirty = due if target else await pipeline.repo.dirty_orders()
    for incident_id, run_id in dirty:
        try:
            await pipeline.project(incident_id, run_id)
            result.zones_reconciled += 1
        except ToolFailure:
            result.failures += 1
    return result


async def recover(pipeline: Pipeline) -> None:
    repo = pipeline.repo
    for incident_id, run_id, receipt_id, outcome in await repo.pending_assignments():
        try:
            await pipeline.assign(
                incident_id,
                run_id,
                previously_held=outcome == "dispatch_held",
                roster_miss_receipt=receipt_id
                if outcome == "no_eligible_technician"
                else None,
            )
        except ToolFailure:
            pass
    for incident_id in await repo.pending_reports():
        run = await repo.claim_pending(incident_id)
        if run is None:
            continue
        try:
            await pipeline.resume(run)
        except ToolFailure:
            pass
    await asyncio.to_thread(repo.photos.expire)


async def periodic(action: Callable[[], Awaitable], seconds: float) -> None:
    while True:
        try:
            await action()
        except Exception as error:  # noqa: BLE001 - Keep later scheduled cycles running.
            logger.warning("Worker cycle failed (%s)", type(error).__name__)
        await asyncio.sleep(seconds)
