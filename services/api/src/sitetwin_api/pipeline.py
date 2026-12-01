import asyncio
import logging
from typing import TypeVar
from uuid import UUID, uuid4, uuid5

from pydantic_ai import Agent

from sitetwin_api.assessment import (
    CONFIDENCE_THRESHOLD,
    DANGERS,
    Assessment,
    apply_policy,
    assess,
    citation_for,
    critical_domains,
)
from sitetwin_api.mcp_client import FacilityClient, ToolFailure
from sitetwin_api.repository import Repository, Run
from sitetwin_contracts.mcp import (
    AssignTechnicianIn,
    AssignTechnicianOut,
    Contract,
    CreateWorkOrderIn,
    CreateWorkOrderOut,
    Domain,
    EscalateSlaIn,
    EscalateSlaOut,
    SearchFacilitySopsIn,
    SearchFacilitySopsOut,
    SopHit,
    UpdateDigitalTwinIn,
    UpdateDigitalTwinOut,
)

logger = logging.getLogger(__name__)
Result = TypeVar("Result", bound=Contract)


class Pipeline:
    def __init__(
        self,
        repo: Repository,
        mcp: FacilityClient,
        agent: Agent[None, Assessment] | None,
    ) -> None:
        self.repo = repo
        self.mcp = mcp
        self.agent = agent

    async def resume(self, run: Run) -> None:
        photo = await asyncio.to_thread(self.repo.photos.get, run.evidence.photo_key)
        if photo is None and run.evidence.photo_issue is None:
            run.evidence.photo_issue = "missing_photo"
        await self.triage(run, photo)

    async def tool(
        self,
        incident_id: UUID,
        run_id: UUID | None,
        name: str,
        request: Contract,
        result_type: type[Result],
        *,
        timeout: float = 8,
    ) -> Result:
        request_id = getattr(request, "request_id", None)
        details = {"attempt_id": str(uuid4())}
        if request_id:
            details["request_id"] = str(request_id)
        await self.repo.record_trace(
            incident_id, run_id, "tool.requested", details, tool=name
        )
        try:
            # The MCP server persists successful calls and outcomes in their write transactions.
            result = await self.mcp.call(name, request, result_type, timeout=timeout)
        except ToolFailure as error:
            await self.repo.record_trace(
                incident_id,
                run_id,
                "tool.failed",
                details | {"code": error.code},
                tool=name,
            )
            raise
        await self.repo.record_trace(
            incident_id, run_id, "tool.returned", details, tool=name
        )
        return result

    async def search(
        self, run: Run, query: str, domain: Domain | None = None
    ) -> list[SopHit]:
        result = await self.tool(
            run.incident_id,
            run.run_id,
            "search_facility_sops",
            SearchFacilitySopsIn(
                incident_id=run.incident_id,
                run_id=run.run_id,
                query=query[:1000],
                domain=domain,
                limit=8,
            ),
            SearchFacilitySopsOut,
            timeout=5,
        )
        # Add human-readable citation metadata alongside the MCP grounding receipt.
        await self.repo.record_trace(
            run.incident_id,
            run.run_id,
            "retrieval.citations",
            {
                "citations": [
                    c.model_dump(mode="json")
                    for hit in result.hits
                    if (c := citation_for(hit))
                ]
            },
        )
        return result.hits

    async def assess_photo(
        self, run: Run, photo: bytes, hits: list[SopHit]
    ) -> Assessment | None:
        proposal = None
        model_name = None
        if self.agent is not None:
            try:
                async with asyncio.timeout(18):
                    proposal, model_name = await assess(
                        self.agent, photo, run.evidence, hits
                    )
            except Exception as error:  # noqa: BLE001 - Provider errors may contain raw evidence.
                logger.warning("Triage assessment failed (%s)", type(error).__name__)
        await self.repo.record_trace(
            run.incident_id,
            run.run_id,
            "assessment.completed",
            {
                "outcome": "assessed",
                "photo_assessment": proposal.photo,
                "confidence": proposal.confidence,
                "observations": proposal.observations,
                "domain": proposal.domain,
                "proposed_priority": proposal.priority,
                "model_name": model_name,
            }
            if proposal
            else {"outcome": "assessment_unavailable"},
        )
        return proposal

    async def triage(self, run: Run, photo: bytes | None) -> None:
        evidence = run.evidence
        domain, _, query = (
            DANGERS[evidence.immediate_danger]
            if evidence.immediate_danger
            else (
                None,
                None,
                f"{run.zone_label} facility fault pump motor electrical leak plumbing HVAC civil safety",
            )
        )
        retrieval_failed = False
        try:
            hits = await self.search(run, query, domain)
        except ToolFailure:
            hits, retrieval_failed = [], True
        proposal = None
        if photo and not evidence.immediate_danger:
            proposal = await self.assess_photo(run, photo, hits)
            if (
                not retrieval_failed
                and proposal
                and proposal.domain
                and not proposal.citations
                and proposal.photo == "usable"
                and proposal.confidence >= CONFIDENCE_THRESHOLD
                and proposal.observations
            ):
                query = " ".join((run.zone_label, *proposal.observations)).replace(
                    "_", " "
                )
                try:
                    additional = await self.search(run, query, proposal.domain)
                except ToolFailure:
                    additional = []
                known = {hit.chunk_id for hit in hits}
                if any(hit.chunk_id not in known for hit in additional):
                    hits = additional + [
                        hit for hit in hits if hit.domain != proposal.domain
                    ]
                    # Preserve a credible visual P1 if the follow-up assessment is unavailable
                    # or leaves the same visibly reported hazard unclassified.
                    grounded = await self.assess_photo(run, photo, hits)
                    if grounded and (
                        not critical_domains(proposal) or critical_domains(grounded)
                    ):
                        proposal = grounded
        summary, approval = apply_policy(
            evidence,
            proposal,
            hits,
            run.revision,
            retrieval_failed=retrieval_failed,
        )
        if (
            not await self.repo.save_decision(run, summary, approval)
            or approval is None
        ):
            return

        if run.issued:
            if approval.priority == "P1" and approval.dispatch_ready:
                await self.dispatch(run.incident_id, run.run_id)
            return

        order = await self.tool(
            run.incident_id,
            run.run_id,
            "create_work_order",
            CreateWorkOrderIn(
                work_order_id=run.incident_id,
                run_id=run.run_id,
                request_id=uuid5(run.run_id, "create_work_order"),
            ),
            CreateWorkOrderOut,
        )
        if order.dispatch_ready:
            await self.dispatch(run.incident_id, run.run_id)
        else:
            await self.project(run.incident_id, run.run_id)

    async def dispatch(self, incident_id: UUID, run_id: UUID | None) -> None:
        try:
            await self.assign(incident_id, run_id)
        finally:
            await self.project(incident_id, run_id)

    async def assign(
        self,
        incident_id: UUID,
        run_id: UUID | None,
        *,
        previously_held: bool = False,
        roster_miss_receipt: int | None = None,
    ) -> None:
        # A held receipt from an earlier deployment is immutable. Use a second
        # stable key for recovery once the order has become eligible.
        operation = "assign_after_hold" if previously_held else "assign_technician"
        if roster_miss_receipt is not None:
            # Workers observing the same committed miss share one retry key.
            operation = f"assign_after_roster_miss:{roster_miss_receipt}"
        await self.tool(
            incident_id,
            run_id,
            "assign_technician",
            AssignTechnicianIn(
                work_order_id=incident_id,
                request_id=uuid5(incident_id, operation),
            ),
            AssignTechnicianOut,
        )

    async def project(self, incident_id: UUID, run_id: UUID | None) -> None:
        await self.tool(
            incident_id,
            run_id,
            "update_digital_twin",
            UpdateDigitalTwinIn(work_order_id=incident_id, request_id=uuid4()),
            UpdateDigitalTwinOut,
        )

    async def escalate(self, incident_id: UUID, run_id: UUID | None) -> EscalateSlaOut:
        return await self.tool(
            incident_id,
            run_id,
            "escalate_sla",
            EscalateSlaIn(work_order_id=incident_id, request_id=uuid4()),
            EscalateSlaOut,
        )
