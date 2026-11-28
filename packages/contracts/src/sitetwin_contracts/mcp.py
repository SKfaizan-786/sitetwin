from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

Domain = Literal["electrical_motor", "plumbing", "hvac_ac", "civil_safety"]
Priority = Literal["P1", "P2", "P3"]
ZoneState = Literal["clear", "routine", "urgent", "critical", "escalated"]
TopK = Annotated[int, Field(strict=True, ge=1, le=8)]
Query = Annotated[str, Field(min_length=1, max_length=1_000)]
Excerpt = Annotated[str, Field(min_length=1, max_length=2_000)]
CosineDistance = Annotated[float, Field(ge=0, le=2, allow_inf_nan=False)]
Version = Annotated[int, Field(ge=0)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class SearchFacilitySopsIn(Contract):
    incident_id: UUID
    run_id: UUID
    query: Query
    domain: Domain | None = None
    limit: TopK = 4


class SopHit(Contract):
    chunk_id: UUID
    sop_key: str
    version: str
    source_path: str
    section_anchor: str
    domain: Domain
    excerpt: Excerpt
    cosine_distance: CosineDistance


class SearchFacilitySopsOut(Contract):
    hits: Annotated[list[SopHit], Field(max_length=8)]


class WorkOrderCommand(Contract):
    work_order_id: UUID
    request_id: UUID


class CreateWorkOrderIn(WorkOrderCommand):
    run_id: UUID


class CreateWorkOrderOut(Contract):
    work_order_id: UUID
    zone_id: UUID
    status: Literal["open"]
    priority: Priority
    domain: Domain | None
    sop_chunk_ids: list[UUID]
    dispatch_ready: bool
    ack_due_at: AwareDatetime


class AssignTechnicianIn(WorkOrderCommand):
    pass


class AssignTechnicianOut(Contract):
    work_order_id: UUID
    outcome: Literal[
        "assigned", "already_assigned", "no_eligible_technician", "dispatch_held"
    ]
    technician_id: UUID | None


class UpdateDigitalTwinIn(WorkOrderCommand):
    pass


class UpdateDigitalTwinOut(Contract):
    zone_id: UUID
    state: ZoneState
    version: Version
    changed: bool


class EscalateSlaIn(WorkOrderCommand):
    pass


class EscalateSlaOut(Contract):
    work_order_id: UUID
    outcome: Literal[
        "escalated", "already_escalated", "not_due", "acknowledged", "not_p1", "closed"
    ]
    escalated_at: AwareDatetime | None
