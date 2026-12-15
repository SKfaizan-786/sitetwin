from uuid import uuid4

import pytest

from sitetwin_api.assessment import Assessment, apply_policy
from sitetwin_api.intake import Evidence, ZoneTag
from sitetwin_contracts.mcp import Domain, SopHit


def hit(
    citation_id: str,
    anchor: str,
    *,
    domain: Domain = "plumbing",
    rule: str = "P2",
    spares: str = "Washer",
) -> SopHit:
    return SopHit(
        chunk_id=uuid4(),
        sop_key="test-procedures",
        version="1.2.0",
        source_path="data/sops/test.md",
        section_anchor=anchor,
        domain=domain,
        excerpt=f"## {citation_id} — Test procedure\n- {rule}: Visible leak.\n- Common spares: {spares}",
        cosine_distance=0.2,
    )


def evaluate(
    ids,
    hits,
    *,
    parts=(),
    priority="P2",
    observations=("fitting_leak",),
    domain="plumbing",
):
    evidence = Evidence(
        zone=ZoneTag(building_code="demo", floor_code="T", zone_code="water-tank"),
        acoustic_profile=None,
        gps_status="unavailable",
        zone_confirmed=False,
        immediate_danger=None,
        photo_issue=None,
    )
    proposal = Assessment(
        photo="usable",
        domain=domain,
        priority=priority,
        confidence=0.95,
        observations=list(observations),
        citations=ids,
        parts=list(parts),
    )
    return apply_policy(evidence, proposal, hits, 0, retrieval_failed=False)


def test_short_sop_ids_resolve_metadata_and_keep_same_domain_secondary():
    primary = hit("SOP-PLUMB-03", "minor-fitting-leak")
    secondary = hit("SOP-PLUMB-02", "tank-overflow", spares="Float valve")
    wrong_domain = hit("SOP-HVAC-01", "smoke-at-air-handler", domain="hvac_ac")
    wrong_priority = hit("SOP-PLUMB-04", "another-fitting", rule="P3")
    summary, approval = evaluate(
        ["SOP-PLUMB-02", "SOP-HVAC-01", "SOP-PLUMB-03", "SOP-PLUMB-04"],
        [primary, secondary, wrong_domain, wrong_priority],
        parts=[
            {"name": "Washer", "part_number": None, "citation_id": "SOP-PLUMB-03"},
            {"name": "Float valve", "part_number": None, "citation_id": "SOP-PLUMB-02"},
        ],
    )
    assert summary.reason == "supported_fault"
    assert summary.rejected_citation_ids == ["SOP-HVAC-01", "SOP-PLUMB-04"]
    assert [c.model_dump() for c in summary.citations] == [
        {
            "chunk_id": chunk.chunk_id,
            "citation_id": citation_id,
            "version": chunk.version,
            "section_anchor": chunk.section_anchor,
        }
        for chunk, citation_id in [
            (secondary, "SOP-PLUMB-02"),
            (primary, "SOP-PLUMB-03"),
        ]
    ]
    assert approval is not None and approval.dispatch_ready
    assert approval.sop_chunk_ids == [secondary.chunk_id, primary.chunk_id]
    assert [part.evidence_chunk_id for part in approval.parts] == [primary.chunk_id]


def test_grounded_spares_are_persisted_once_regardless_of_case():
    primary = hit("SOP-PLUMB-03", "minor-fitting-leak", spares="Washer, gasket")
    _, approval = evaluate(
        ["SOP-PLUMB-03"],
        [primary],
        parts=[
            {"name": name, "part_number": None, "citation_id": "SOP-PLUMB-03"}
            for name in ("Washer", "WASHER", "washer")
        ],
    )
    assert approval is not None
    assert [part.name for part in approval.parts] == ["Washer"]


@pytest.mark.parametrize(
    ("ids", "rejected"),
    [
        (["SOP-PLUMB-03", "SOP-FAKE-99"], ["SOP-FAKE-99"]),
        (["SOP-ELEC-01"], ["SOP-ELEC-01"]),
    ],
)
def test_grounding_rejects_wrong_domain_or_fabricated_id(ids, rejected):
    summary, approval = evaluate(
        ids,
        [
            hit("SOP-PLUMB-03", "minor-fitting-leak"),
            hit("SOP-PLUMB-02", "tank-overflow"),
            hit("SOP-ELEC-01", "smoke-at-motor", domain="electrical_motor"),
        ],
    )
    assert approval is None
    assert summary.reason == "ungrounded_citation"
    assert summary.citations == []
    assert summary.rejected_citation_ids == rejected


@pytest.mark.parametrize(
    ("priority", "citation_id", "anchor"),
    [
        ("P2", "SOP-PLUMB-01", "flooding-near-electrical"),
        ("P3", "SOP-PLUMB-02", "tank-overflow"),
    ],
)
def test_noncritical_fault_accepts_retrieved_same_domain_priority_rule(
    priority, citation_id, anchor
):
    procedure = hit(citation_id, anchor, rule=priority)
    summary, approval = evaluate([citation_id], [procedure], priority=priority)
    assert summary.reason == "supported_fault"
    assert summary.rejected_citation_ids == []
    assert approval is not None and approval.dispatch_ready
    assert approval.sop_chunk_ids == [procedure.chunk_id]


def test_critical_observation_keeps_strict_section_matching():
    primary = hit("SOP-PLUMB-01", "flooding-near-electrical", rule="P1")
    unrelated = hit("SOP-PLUMB-03", "minor-fitting-leak", rule="P1")
    summary, approval = evaluate(
        ["SOP-PLUMB-03", "SOP-PLUMB-01"],
        [primary, unrelated],
        priority="P1",
        observations=["flooding_near_electrical"],
    )
    assert summary.rejected_citation_ids == ["SOP-PLUMB-03"]
    assert approval is not None and approval.dispatch_ready
    assert approval.sop_chunk_ids == [primary.chunk_id]

    summary, approval = evaluate(
        ["SOP-PLUMB-03"],
        [unrelated],
        priority="P1",
        observations=["flooding_near_electrical"],
    )
    assert summary.reason == "ungrounded_citation"
    assert approval is not None and not approval.dispatch_ready
    assert approval.sop_chunk_ids == []


@pytest.mark.parametrize("rule", ["P2", "P1"])
def test_noncritical_civil_p1_requires_grounded_p2_rule(rule):
    handrail = hit("SOP-CIVIL-02", "loose-handrail", domain="civil_safety", rule=rule)
    summary, approval = evaluate(
        ["SOP-CIVIL-02"],
        [handrail],
        domain="civil_safety",
        priority="P1",
        observations=("loose_handrail", "wall_damage"),
    )
    if rule == "P1":
        assert approval is None
        assert summary.reason == "ungrounded_citation"
        return
    assert summary.reason == "supported_fault"
    assert summary.confidence == 0.95
    assert [citation.citation_id for citation in summary.citations] == ["SOP-CIVIL-02"]
    assert approval is not None and approval.dispatch_ready
    assert approval.priority == "P2"
    assert approval.sop_chunk_ids == [handrail.chunk_id]
