"""Mentions of the Factur-X PDF template (Jinja only, no WeasyPrint: runs on the host)."""

from __future__ import annotations

from html import unescape
from typing import Any

from app.models import InvoicePayload
from app.render import render_html

DEBITS_MENTION = "Option pour le paiement de la taxe d'après les débits."


def _html(payload: dict[str, Any]) -> str:
    return unescape(render_html(InvoicePayload(**payload).model_dump()))


def test_services_shows_identifiers_and_operation_nature(make_payload: Any) -> None:
    html = _html(make_payload("services"))
    assert "SIRET 912 345 678 00003" in html
    assert "SIREN 912 345 678" in html
    assert "SIREN 852 147 963" in html
    assert "Nature de l'opération : Prestation de services" in html


def test_mixte_debits_shows_category_and_debits_mention(make_payload: Any) -> None:
    html = _html(make_payload("mixte_debits"))
    assert "Livraison de biens et prestation de services" in html
    assert DEBITS_MENTION in html


def test_debits_mention_absent_without_flag(make_payload: Any) -> None:
    payload = make_payload("mixte_debits")
    payload["vatOnDebitsApplies"] = False
    assert DEBITS_MENTION not in _html(payload)
    assert DEBITS_MENTION not in _html(make_payload("biens_livraison"))


def test_biens_livraison_shows_delivery_address(make_payload: Any) -> None:
    html = _html(make_payload("biens_livraison"))
    assert "Adresse de livraison" in html
    assert "3 rue du Dépôt" in html
    assert "13001 Marseille" in html


def test_client_public_shows_buyer_siret(make_payload: Any) -> None:
    assert "SIRET 732 829 320 00009" in _html(make_payload("client_public"))


def test_no_category_means_no_nature_line_nor_mention(make_payload: Any) -> None:
    html = _html(make_payload("normal_mono"))
    assert "Nature de l'opération" not in html
    assert DEBITS_MENTION not in html
    assert "Adresse de livraison" not in html


def test_delivery_address_is_html_escaped(make_payload: Any) -> None:
    payload = make_payload("biens_livraison")
    payload["deliveryAddress"]["street"] = "<script>x</script>"
    raw = render_html(InvoicePayload(**payload).model_dump())
    assert "&lt;script&gt;" in raw
    assert "<script>" not in raw
