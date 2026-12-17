"""Unit tests for the FACTURX_BASE_ENGINE switch in app.render.render_pdfa3b."""

import pytest

from app import render


@pytest.fixture
def engine_calls(monkeypatch):
    """Stub both PDF/A-3b render engines and record calls."""
    calls: list[tuple[str, dict]] = []

    def fake_weasyprint(payload: dict) -> bytes:
        calls.append(("weasyprint", payload))
        return b"%PDF-weasyprint"

    def fake_ghostscript(payload: dict) -> bytes:
        calls.append(("ghostscript", payload))
        return b"%PDF-ghostscript"

    monkeypatch.setattr(render, "render_pdfa3b_weasyprint", fake_weasyprint)
    monkeypatch.setattr(render, "render_pdfa3b_ghostscript", fake_ghostscript)
    return calls


def test_render_pdfa3b_defaults_to_weasyprint_when_unset(monkeypatch, engine_calls):
    monkeypatch.delenv("FACTURX_BASE_ENGINE", raising=False)
    payload = {"invoice": "INV-1"}

    result = render.render_pdfa3b(payload)

    assert result == b"%PDF-weasyprint"
    assert engine_calls == [("weasyprint", payload)]


@pytest.mark.parametrize("env_value", ["ghostscript", " GhostScript "])
def test_render_pdfa3b_uses_ghostscript_when_configured(
    monkeypatch, engine_calls, env_value
):
    monkeypatch.setenv("FACTURX_BASE_ENGINE", env_value)
    payload = {"invoice": "INV-2"}

    result = render.render_pdfa3b(payload)

    assert result == b"%PDF-ghostscript"
    assert engine_calls == [("ghostscript", payload)]


def test_render_pdfa3b_falls_back_to_weasyprint_for_other_values(
    monkeypatch, engine_calls
):
    monkeypatch.setenv("FACTURX_BASE_ENGINE", "other")
    payload = {"invoice": "INV-3"}

    result = render.render_pdfa3b(payload)

    assert result == b"%PDF-weasyprint"
    assert engine_calls == [("weasyprint", payload)]
