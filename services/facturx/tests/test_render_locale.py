"""Document language of the Factur-X PDF (D-23): visible text follows `locale`, the XML never does."""

from __future__ import annotations

from html import unescape
from typing import Any

import pytest
from pydantic import ValidationError

from app.cii import build_cii_xml
from app.models import InvoicePayload
from app.render import render_html


def _html(payload: dict[str, Any]) -> str:
    return unescape(render_html(InvoicePayload(**payload).model_dump()))


def _with_locale(payload: dict[str, Any], locale: str) -> dict[str, Any]:
    return {**payload, "locale": locale}


def test_english_payload_renders_english_title_and_date(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    html = _html(_with_locale(payload, "en"))
    assert '<html lang="en">' in html
    assert "<h1>Invoice " in html
    assert "Issue date: " in html
    assert "5 July 2026" in html
    assert "Date d'émission" not in html


def test_french_payload_keeps_todays_title_and_date(make_payload: Any) -> None:
    html = _html(_with_locale(make_payload("normal_mono"), "fr"))
    assert '<html lang="fr">' in html
    assert "<h1>Facture " in html
    assert "Date d'émission : 05/07/2026" in html


def test_missing_locale_renders_exactly_like_fr(make_payload: Any) -> None:
    payload = make_payload("services")
    assert "locale" not in payload
    assert _html(payload) == _html(_with_locale(payload, "fr"))


def test_unknown_locale_is_rejected(make_payload: Any) -> None:
    with pytest.raises(ValidationError):
        InvoicePayload(**_with_locale(make_payload("normal_mono"), "de"))


@pytest.mark.parametrize("fixture_id", ["normal_mono", "franchise", "intracom", "depot_paye", "mixte_debits"])
def test_cii_xml_is_identical_for_fr_and_en(make_payload: Any, fixture_id: str) -> None:
    payload = make_payload(fixture_id)
    xml_fr = build_cii_xml(InvoicePayload(**_with_locale(payload, "fr")))
    xml_en = build_cii_xml(InvoicePayload(**_with_locale(payload, "en")))
    assert xml_fr == xml_en
