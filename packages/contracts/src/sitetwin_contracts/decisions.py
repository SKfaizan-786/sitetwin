from typing import Annotated, Literal
from uuid import UUID

from pydantic import Field, StrictBool

from sitetwin_contracts.mcp import Contract, Domain, Priority

APPROVED_DECISION_EVENT = "decision.approved"
RETRIEVAL_EVENT = "tool.search_facility_sops"
SLA_ESCALATED_EVENT = "sla.escalated"


class RetrievedSopChunks(Contract):
    evidence_revision: Annotated[int, Field(strict=True, ge=0)]
    chunk_ids: Annotated[list[UUID], Field(max_length=8)]


class ApprovedPart(Contract):
    name: Annotated[str, Field(min_length=1, max_length=200)]
    part_number: Annotated[str, Field(min_length=1, max_length=100)] | None
    evidence_chunk_id: UUID


class ApprovedWorkOrderDecision(Contract):
    """The API writes this to the approved-decision trace after applying policy."""

    evidence_revision: Annotated[int, Field(strict=True, ge=0)]
    domain: Domain | None
    priority: Priority
    sop_chunk_ids: list[UUID]
    parts: list[ApprovedPart]
    dispatch_ready: StrictBool
    part_disposition: Literal["supported", "verify_on_site"]
