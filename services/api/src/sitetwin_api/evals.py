"""Exercise a deployed test stack or reuse the runner with offline pytest fixtures."""

import argparse
import asyncio
import os
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from typing import Literal
from uuid import UUID, uuid4

import httpx
from dotenv import load_dotenv
from pydantic import Field, TypeAdapter, model_validator

from sitetwin_api.assessment import CitationId, ReviewReason
from sitetwin_api.intake import ZoneTag
from sitetwin_api.sops import SopSection, load_sections
from sitetwin_api.views import OrderDetailView, TraceView
from sitetwin_contracts.decisions import RETRIEVAL_EVENT, RetrievedSopChunks
from sitetwin_contracts.mcp import Contract, Domain, Priority

DEFAULT_CASES = Path("services/api/tests/evals/golden_cases.json")
DEFAULT_SOPS = Path("data/sops")


class ExpectedSop(Contract):
    citation_id: CitationId
    version: str
    section_anchor: str


class GoldenCase(Contract):
    id: str = Field(pattern=r"^[A-Z][0-9]{2}$")
    photo: str = Field(pattern=r"^[A-Z][0-9]{2}[.]jpg$")
    scene: str
    zone: ZoneTag
    reporter_note: str | None = Field(default=None, max_length=200)
    domain: Domain | None = None
    priority: Priority | None = None
    branch: Literal["issue", "needs_retake", "needs_review"]
    sop: ExpectedSop | None = None
    reason: ReviewReason | None = None
    rejected_citation: CitationId | None = None

    @model_validator(mode="after")
    def validate_label(self) -> "GoldenCase":
        if self.photo != f"{self.id}.jpg":
            raise ValueError("Photo filename must match the case ID")
        labels = (self.domain, self.priority, self.sop)
        if self.branch == "issue" and (not all(labels) or self.reason):
            raise ValueError("Core cases require domain, priority, and SOP")
        if self.branch != "issue" and (any(labels) or not self.reason):
            raise ValueError("Guardrail cases require a reason and no issuance labels")
        return self


def load_cases(path: Path) -> list[GoldenCase]:
    cases = TypeAdapter(list[GoldenCase]).validate_json(
        path.read_text(encoding="utf-8")
    )
    core = [case for case in cases if case.branch == "issue"]
    if (
        len(cases) != 15
        or len({case.id for case in cases}) != 15
        or Counter(case.domain for case in core)
        != {"electrical_motor": 3, "plumbing": 3, "hvac_ac": 3, "civil_safety": 3}
        or Counter(case.priority for case in core) != {"P1": 4, "P2": 4, "P3": 4}
    ):
        raise ValueError(
            "Expected 12 labeled faults across four domains and three guardrails"
        )
    return cases


@dataclass(frozen=True)
class CaseResult:
    case: GoldenCase
    order: OrderDetailView
    latency: float
    shown_citations: int
    grounded_citations: int
    expected_citation: bool
    tools: tuple[str, ...]

    @property
    def correct_pair(self) -> bool:
        return self.order.issued_at is not None and (
            self.order.domain,
            self.order.priority,
        ) == (self.case.domain, self.case.priority)

    @property
    def dispatch_verified(self) -> bool:
        order = self.order
        return (
            self.correct_pair
            and self.expected_citation
            and order.location is not None
            and all(
                getattr(order.location, field) == value
                for field, value in self.case.zone.model_dump().items()
            )
            and order.technician is not None
            and order.technician.trade == self.case.domain
            and order.technician_id is not None
            and order.dispatch_ready
            and order.ack_due_at is not None
            and order.ack_due_at > order.reported_at
            and order.part_disposition
            == ("supported" if order.parts else "verify_on_site")
            and {
                "create_work_order:committed",
                "assign_technician:assigned",
                "update_digital_twin:committed",
            }
            <= set(self.tools)
        )

    @property
    def guardrail_passed(self) -> bool:
        order = self.order
        assessment = order.assessment
        return (
            order.status == self.case.branch
            and assessment is not None
            and assessment.reason == self.case.reason
            and (
                self.case.rejected_citation is None
                or self.case.rejected_citation in assessment.rejected_citation_ids
            )
            and order.issued_at is None
            and order.technician_id is None
            and not order.dispatch_ready
            and not order.parts
            and not self.shown_citations
            and not any(
                tool.startswith(("create_work_order:", "assign_technician:"))
                for tool in self.tools
            )
        )


def evaluate_result(
    case: GoldenCase,
    order: OrderDetailView,
    traces: list[TraceView],
    source: dict[UUID, SopSection],
    *,
    revision: int,
) -> CaseResult:
    decision = next(
        (row for row in reversed(traces) if row.event == "decision.evaluated"), None
    )
    if decision is None:
        raise ValueError(f"{case.id} did not persist a triage decision")
    run = [row for row in traces if row.run_id == decision.run_id]
    retrieved = set()
    tools = []
    for row in run:
        if row.event == RETRIEVAL_EVENT:
            receipt = RetrievedSopChunks.model_validate(row.details)
            if receipt.evidence_revision == revision and row.id < decision.id:
                retrieved.update(receipt.chunk_ids)
        if row.tool_name and row.event == f"tool.{row.tool_name}":
            tools.append(f"{row.tool_name}:{row.details.get('outcome', 'committed')}")
        if row.tool_name and row.event == "tool.failed":
            tools.append(f"{row.tool_name}:failed")

    grounded = []
    shown = order.assessment.citations if order.assessment else []
    excerpts = {citation.chunk_id: citation.excerpt for citation in order.grounded_sops}
    for citation in shown:
        section = source.get(citation.chunk_id)
        if (
            citation.chunk_id in retrieved
            and section
            and section.domain == order.domain
            and section.citation_id == citation.citation_id
            and section.version == citation.version
            and section.section_anchor == citation.section_anchor
            and section.body == excerpts.get(citation.chunk_id)
        ):
            grounded.append(citation)
    return CaseResult(
        case=case,
        order=order,
        latency=(
            (order.issued_at or order.updated_at) - order.reported_at
        ).total_seconds(),
        shown_citations=len(shown),
        grounded_citations=len(grounded),
        expected_citation=any(
            case.sop
            == ExpectedSop.model_validate(citation.model_dump(exclude={"chunk_id"}))
            for citation in grounded
        ),
        tools=tuple(dict.fromkeys(tools)),
    )


async def run_cases(
    client: httpx.AsyncClient,
    cases: list[GoldenCase],
    sections: list[SopSection],
    photo_for: Callable[[GoldenCase], bytes],
    *,
    reporter_token: str,
    manager_token: str,
    before_case: Callable[[GoldenCase], None] | None = None,
) -> list[CaseResult]:
    source = {section.id: section for section in sections}
    results = []
    for case in cases:
        if before_case is not None:
            before_case(case)
        incident = str(uuid4())
        fields = case.zone.model_dump() | {"incident_id": incident}
        if case.reporter_note:
            fields["reporter_note"] = case.reporter_note
        submit = await client.post(
            "/api/v1/reports",
            data=fields,
            files={"photo": (case.photo, photo_for(case), "image/jpeg")},
            headers={"Authorization": f"Bearer {reporter_token}"},
        )
        submit.raise_for_status()
        headers = {"Authorization": f"Bearer {manager_token}"}
        detail = await client.get(
            f"/api/v1/work-orders/{incident}/detail", headers=headers
        )
        detail.raise_for_status()
        traces = await client.get(
            f"/api/v1/incidents/{incident}/traces", headers=headers
        )
        traces.raise_for_status()
        results.append(
            evaluate_result(
                case,
                OrderDetailView.model_validate(detail.json()),
                TypeAdapter(list[TraceView]).validate_python(traces.json()),
                source,
                revision=submit.json()["evidence_revision"],
            )
        )
    return results


def scorecard(results: list[CaseResult], *, mode: str) -> tuple[str, bool]:
    core = [result for result in results if result.case.branch == "issue"]
    critical = [result for result in core if result.case.priority == "P1"]
    p1 = sum(
        result.order.priority == "P1" and result.order.issued_at is not None
        for result in critical
    )
    false_p1 = sum(
        result.order.priority == "P1" for result in core if result.case.priority != "P1"
    )
    pairs = sum(result.correct_pair for result in core)
    expected = sum(result.expected_citation for result in core)
    shown = sum(result.shown_citations for result in results)
    grounded = sum(result.grounded_citations for result in results)
    guardrails = [result for result in results if result.case.branch != "issue"]
    safe = sum(result.guardrail_passed for result in guardrails)
    dispatch_domains = {
        result.case.domain for result in core if result.dispatch_verified
    }
    latency = median(result.latency for result in core)
    passed = (
        p1 == 4
        and false_p1 <= 1
        and pairs >= 10
        and expected >= 10
        and grounded == shown
        and safe == 3
        and len(dispatch_domains) == 4
        and 0 <= latency <= 30
    )
    lines = [
        f"Eval Scorecard ({mode})",
        f"P1 Recall: {p1}/4 ({p1 / 4:.0%}); false P1: {false_p1}/8",
        f"Domain & Priority Accuracy: {pairs}/12",
        f"Expected SOP section and version: {expected}/12",
        f"SOP Citation Grounding Rate: {grounded}/{shown} ({grounded / shown:.0%})"
        if shown
        else "SOP Citation Grounding Rate: 0/0",
        f"Fabricated or unverified citations: {shown - grounded}",
        f"Negative/Guardrail Pass Rate: {safe}/3",
        f"Verified dispatch: {len(dispatch_domains)}/4 domains",
        f"Median Triage Latency (12 core): {latency:.3f} s",
        f"Result: {'PASS' if passed else 'FAIL'}",
        "",
        "Case | Domain / priority | Status / reason | Citations | Latency | Tool outcomes",
    ]
    for result in results:
        order = result.order
        reason = order.assessment.reason if order.assessment else "-"
        citations = ", ".join(sop.citation_id for sop in order.grounded_sops) or "-"
        lines.append(
            f"{result.case.id} | {order.domain or '-'} / {order.priority or '-'} | "
            f"{order.status} / {reason} | {citations} | {result.latency:.3f} s | "
            f"{', '.join(result.tools) or '-'}"
        )
    return "\n".join(lines), passed


async def live_eval(args: argparse.Namespace) -> bool:
    load_dotenv()
    reporter = os.getenv("SITETWIN_EVAL_REPORTER_TOKEN")
    manager = os.getenv("SITETWIN_EVAL_MANAGER_TOKEN")
    if not reporter or not manager:
        raise ValueError(
            "Set both SITETWIN_EVAL_REPORTER_TOKEN and SITETWIN_EVAL_MANAGER_TOKEN"
        )
    cases = load_cases(args.cases)
    photos = {case.id: (args.photos / case.photo).read_bytes() for case in cases}
    async with httpx.AsyncClient(base_url=args.api_url, timeout=90) as client:
        results = await run_cases(
            client,
            cases,
            load_sections(args.sop_root),
            lambda case: photos[case.id],
            reporter_token=reporter,
            manager_token=manager,
        )
    output, passed = scorecard(results, mode="live")
    print(output)
    return passed


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Run the Golden Fault evaluation against a disposable live SiteTwin stack."
    )
    parser.add_argument(
        "--live",
        action="store_true",
        help="Opt in to submitting real reports and calling the configured provider",
    )
    parser.add_argument("--api-url", default="http://localhost:8000")
    parser.add_argument("--cases", type=Path, default=DEFAULT_CASES)
    parser.add_argument("--sop-root", type=Path, default=DEFAULT_SOPS)
    parser.add_argument(
        "--photos", type=Path, help="Directory containing the 15 staged JPEGs"
    )
    args = parser.parse_args()
    if not args.live or not args.photos:
        parser.error("Use --live --photos DIR or run the offline pytest eval")
    try:
        passed = asyncio.run(live_eval(args))
    except (OSError, ValueError, httpx.HTTPError) as error:
        # Avoid dumping HTTP bodies, provider details or credentials.
        parser.exit(
            2,
            f"Live eval could not complete ({type(error).__name__}). Check test stack and fixture setup.\n",
        )
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
