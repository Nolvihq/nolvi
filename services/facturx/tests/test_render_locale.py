"""Document language of the Factur-X PDF (D-23): visible text follows `locale`, the XML never does."""

from __future__ import annotations

import shutil
import subprocess
from html import unescape
from pathlib import Path
from typing import Any

import pytest
from facturx import get_xml_from_pdf, xml_check_schematron
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.cii import build_cii_xml
from app.main import app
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


FRENCH_LABELS = (
    "Vendeur",
    "Acheteur",
    "Qté",
    "PU HT",
    "Taux TVA",
    "Base HT",
    "Montant TVA",
    "Total TTC",
    "Échéance",
    "Devise :",
    "Facture",
)


def test_english_franchise_shows_the_english_mention_from_the_regime(make_payload: Any) -> None:
    payload = make_payload("franchise")
    stored_french = payload["vatSnapshot"]["legalMention"]
    html = _html(_with_locale(payload, "en"))
    assert "VAT exempt under article 293B CGI" in html
    assert stored_french not in html


def test_english_intracom_shows_the_reverse_charge_mention(make_payload: Any) -> None:
    html = _html(_with_locale(make_payload("intracom"), "en"))
    assert "Reverse charge: VAT due by recipient" in html
    assert "Autoliquidation" not in html


def test_english_normal_regime_shows_no_regime_mention(make_payload: Any) -> None:
    html = _html(_with_locale(make_payload("normal_mono"), "en"))
    assert "VAT exempt" not in html
    assert "Reverse charge" not in html


def test_french_franchise_still_shows_the_stored_french_mention(make_payload: Any) -> None:
    payload = make_payload("franchise")
    html = _html(_with_locale(payload, "fr"))
    assert payload["vatSnapshot"]["legalMention"] in html
    assert "VAT exempt" not in html


@pytest.mark.parametrize("fixture_id", ["services", "mixte_debits", "biens_livraison", "depot_paye", "solde_plafonne"])
def test_english_render_has_no_remaining_french_label(make_payload: Any, fixture_id: str) -> None:
    html = _html(_with_locale(make_payload(fixture_id), "en"))
    for label in FRENCH_LABELS:
        assert label not in html, f"{label!r} still French in the English {fixture_id} render"
    assert "Option pour le paiement" not in html


def test_english_deposit_labels_and_gap_note(make_payload: Any) -> None:
    html = _html(_with_locale(make_payload("depot_paye"), "en"))
    assert "<h1>Deposit invoice " in html
    assert "Deposit paid on " in html
    assert "Net payable" in html
    final = _html(_with_locale(make_payload("solde_plafonne"), "en"))
    assert "Deposit invoices: " in final
    assert " dated " in final


def test_english_vat_on_debits_mention(make_payload: Any) -> None:
    html = _html(_with_locale(make_payload("mixte_debits"), "en"))
    assert "Option for payment of VAT on debits." in html
    assert "Supply of goods and provision of services" in html


# Container-only: veraPDF, WeasyPrint and the schematron live in the service image.
_VERAPDF = shutil.which("verapdf")


@pytest.mark.skipif(_VERAPDF is None, reason="veraPDF only exists in the service image")
@pytest.mark.parametrize("fixture_id", ["normal_mono", "franchise", "depot_paye"])
def test_english_render_is_pdfa3b_conformant_with_the_same_xml(
    make_payload: Any, fixture_id: str, tmp_path: Path
) -> None:
    client = TestClient(app)
    payload = make_payload(fixture_id)
    pdf_en = client.post("/facturx/generate", json=_with_locale(payload, "en"))
    pdf_fr = client.post("/facturx/generate", json=_with_locale(payload, "fr"))
    assert pdf_en.status_code == 200, pdf_en.text
    assert pdf_fr.status_code == 200, pdf_fr.text

    target = tmp_path / f"{fixture_id}-en.pdf"
    target.write_bytes(pdf_en.content)
    result = subprocess.run(
        [str(_VERAPDF), "-f", "3b", str(target)], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, f"veraPDF -f 3b FAILED for the English {fixture_id}:\n{result.stdout}\n{result.stderr}"
    assert 'isCompliant="true"' in result.stdout

    _, xml_en = get_xml_from_pdf(pdf_en.content)
    _, xml_fr = get_xml_from_pdf(pdf_fr.content)
    assert xml_en == xml_fr
    assert xml_check_schematron(xml_en) is True
