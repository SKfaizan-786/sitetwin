from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

from pydantic_ai.exceptions import ModelHTTPError

from sitetwin_api import pipeline
from sitetwin_api.assessment import Assessment


async def test_assess_photo_returns_retry_result_without_unavailable_trace(monkeypatch):
    proposal = Assessment(
        photo="usable",
        domain="plumbing",
        priority="P2",
        confidence=0.96,
        observations=["fitting_leak"],
        citations=[],
        parts=[],
    )
    assess = AsyncMock(side_effect=[ModelHTTPError(429, "test"), (proposal, "test")])
    monkeypatch.setattr(pipeline, "assess", assess)
    monkeypatch.setattr(pipeline, "ASSESSMENT_RETRY_DELAY", 0)
    trace = AsyncMock()
    service = pipeline.Pipeline(SimpleNamespace(record_trace=trace), None, object())
    run = SimpleNamespace(incident_id=uuid4(), run_id=uuid4(), evidence=object())

    assert await service.assess_photo(run, b"synthetic image", []) is proposal
    assert assess.await_count == 2
    trace.assert_awaited_once()
    assert trace.call_args.args[2] == "assessment.completed"
    assert trace.call_args.args[3]["outcome"] == "assessed"
