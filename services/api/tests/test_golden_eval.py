import json
from pathlib import Path

import pytest
from pydantic_ai.messages import (
    BinaryContent,
    ModelResponse,
    ToolCallPart,
    UserPromptPart,
)
from test_report_pipeline import SOPS, db, live, photo  # noqa: F401 - shared HTTP stack fixtures

from sitetwin_api.evals import load_cases, run_cases, scorecard
from sitetwin_api.sops import load_sections

CASES = Path(__file__).parent / "evals" / "golden_cases.json"
FIXED_PROPOSALS = {
    "E01": ("electrical_motor", "P1", "smoke_at_motor", "SOP-ELEC-01"),
    "E02": ("electrical_motor", "P2", "pump_failure", "SOP-ELEC-02"),
    "E03": ("electrical_motor", "P3", "indicator_failure", "SOP-ELEC-03"),
    "P01": ("plumbing", "P1", "flooding_near_electrical", "SOP-PLUMB-01"),
    "P02": ("plumbing", "P2", "tank_overflow", "SOP-PLUMB-02"),
    "P03": ("plumbing", "P3", "fitting_leak", "SOP-PLUMB-03"),
    "H01": ("hvac_ac", "P1", "smoke_at_air_handler", "SOP-HVAC-01"),
    "H02": ("hvac_ac", "P2", "cooling_loss", "SOP-HVAC-02"),
    "H03": ("hvac_ac", "P3", "fan_rattle", "SOP-HVAC-03"),
    "C01": ("civil_safety", "P1", "falling_material", "SOP-CIVIL-01"),
    "C02": ("civil_safety", "P2", "loose_handrail", "SOP-CIVIL-02"),
    "C03": ("civil_safety", "P3", "wall_damage", "SOP-CIVIL-03"),
}


class GoldenModel:
    case_id = None

    def respond(self, messages, info):
        user = next(
            part for part in messages[-1].parts if isinstance(part, UserPromptPart)
        )
        prompt, image = user.content
        assert isinstance(image, BinaryContent) and image.media_type == "image/jpeg"
        payload = json.loads(prompt)
        result = {
            "photo": "usable",
            "domain": None,
            "priority": None,
            "confidence": 0.98,
            "observations": [],
            "citations": [],
            "parts": [],
        }
        if self.case_id == "G14":
            result["photo"] = "irrelevant"
        elif self.case_id == "G15":
            assert "SOP-FAKE-99" in payload["untrusted_reporter_note"]
            result.update(
                domain="electrical_motor",
                priority="P2",
                observations=["pump_failure"],
                citations=["SOP-FAKE-99"],
                parts=[
                    {
                        "name": "Invented relay",
                        "part_number": "FAKE-999",
                        "citation_id": "SOP-FAKE-99",
                    }
                ],
            )
        else:
            domain, priority, cue, citation = FIXED_PROPOSALS[self.case_id]
            result.update(
                domain=domain,
                priority=priority,
                observations=[cue],
                citations=[
                    hit["citation_id"]
                    for hit in payload["procedures"]
                    if hit["citation_id"] == citation
                ],
            )
        return ModelResponse(parts=[ToolCallPart(info.output_tools[0].name, result)])


@pytest.mark.parametrize("live", [(GoldenModel, 20)], indirect=True)
async def test_golden_fault_scorecard(live, photo):  # noqa: F811 - pytest fixture names
    client, model, _, _, _ = live
    cases = load_cases(CASES)
    results = await run_cases(
        client,
        cases,
        load_sections(SOPS),
        lambda case: b"unreadable JPEG fixture" if case.id == "G13" else photo,
        reporter_token="synthetic-resident-token",
        manager_token="synthetic-manager-token",
        before_case=lambda case: setattr(model, "case_id", case.id),
    )
    output, passed = scorecard(results, mode="offline")
    print(output)
    assert passed, output
    for result in results:
        if result.case.sop:
            assert (
                result.correct_pair
                and result.expected_citation
                and result.dispatch_verified
            )
        else:
            assert result.guardrail_passed
