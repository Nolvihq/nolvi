"""Fast host-side tests: no WeasyPrint/veraPDF, run on any dev machine."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_ok() -> None:
    """GET /health returns 200 {"status": "ok"}."""
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


def test_generate_stub_returns_501() -> None:
    """POST /facturx/generate is a 501 stub until Plan 03-05."""
    res = client.post("/facturx/generate")
    assert res.status_code == 501


def test_sample_payload_shape(sample_payload: dict) -> None:
    """The spike fixture is internally consistent (literal HT, VAT, TTC)."""
    assert sample_payload["htTotal"] == "99.95"
    assert sample_payload["vatTotal"] == "19.99"
    assert sample_payload["ttcTotal"] == "119.94"
    assert sample_payload["seller"]["country"] == "FR"
    assert sample_payload["buyer"]["country"] == "FR"
