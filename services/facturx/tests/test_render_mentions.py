"""Mentions of the Factur-X PDF template (Jinja only, no WeasyPrint: runs on the host)."""

from __future__ import annotations

from html import unescape
from typing import Any

import pytest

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


def test_paid_deposit_shows_title_collection_date_and_net_due(make_payload: Any) -> None:
    html = _html(make_payload("depot_paye"))
    assert "<title>Facture d'acompte FA-2026-0010</title>" in html
    assert "<h1>Facture d'acompte FA-2026-0010</h1>" in html
    assert "Acompte versé le 01/07/2026" in html
    assert "Échéance" not in html
    assert "Date d'émission : 05/07/2026" in html
    assert "Net à payer</td><td class=\"num\">0.00 EUR</td>" in html


def test_paid_deposit_net_due_is_the_last_totals_row(make_payload: Any) -> None:
    html = _html(make_payload("depot_paye"))
    totals = html[html.index('<table class="totals">') :]
    assert totals.index("Total TTC") < totals.index("Net à payer") < totals.index("</table>")


def test_paid_deposit_without_gap_has_no_gap_note(make_payload: Any) -> None:
    assert "Écart de" not in _html(make_payload("depot_paye"))


def test_paid_deposit_with_gap_shows_the_rounding_note(make_payload: Any) -> None:
    payload = make_payload("depot_paye")
    payload["deposit"].update({"collectedAmount": "600.01", "gapAmount": "0.01"})
    html = _html(payload)
    assert (
        "Écart de 0.01 EUR entre le TTC de la facture et le montant encaissé (600.01 EUR) : "
        "arrondi du HT et de la TVA."
    ) in html


@pytest.mark.parametrize("fixture_id", ["avoir_depot", "avoir_solde", "avoir_services"])
def test_credit_notes_do_not_list_their_bg3_as_deposit_invoices(make_payload: Any, fixture_id: str) -> None:
    assert "Factures d'acompte" not in _html(make_payload(fixture_id))


@pytest.mark.parametrize("fixture_id", ["services", "solde_historique", "avoir_depot", "avoir_services"])
def test_net_due_and_gap_note_only_appear_on_the_paid_deposit(make_payload: Any, fixture_id: str) -> None:
    html = _html(make_payload(fixture_id))
    assert "Net à payer" not in html
    assert "Écart de" not in html
    assert "Acompte versé le" not in html.replace("Acompte versé le 15/03/2026", "")


def test_balance_lists_the_numbered_deposit_invoices(make_payload: Any) -> None:
    html = _html(make_payload("solde_deux_taux"))
    assert "Factures d'acompte : FA-2026-0001 du 01/11/2026, FA-2026-0002 du 05/11/2026" in html
    assert "<title>Facture FA-2026-0100</title>" in html


def test_balance_with_only_historic_deposits_has_no_reference_line(make_payload: Any) -> None:
    html = _html(make_payload("solde_historique"))
    assert "Factures d'acompte" not in html


def test_deposit_credit_note_keeps_the_credit_note_title(make_payload: Any) -> None:
    html = _html(make_payload("avoir_depot"))
    assert "<h1>Avoir FA-2026-0001</h1>" in html
    assert "Facture d'acompte FA" not in html


def test_standard_invoice_keeps_title_and_due_date(make_payload: Any) -> None:
    html = _html(make_payload("services"))
    assert "<h1>Facture FA-2026-0001</h1>" in html
    assert "Échéance : 04/08/2026" in html


def test_french_deposit_labels_are_exposed_in_the_label_table() -> None:
    from app.render import _jinja

    labels = _jinja.globals["LABELS"]["fr"]
    assert labels["deposit_invoice_title"] == "Facture d'acompte"
    assert labels["deposit_paid_on"] == "Acompte versé le"
    assert labels["deposit_net_due"] == "Net à payer"
    assert labels["deposit_references"] == "Factures d'acompte"
    assert labels["deposit_gap_suffix"] == "arrondi du HT et de la TVA."


def test_deposit_reference_numbers_are_html_escaped(make_payload: Any) -> None:
    payload = make_payload("solde_plafonne")
    parsed = InvoicePayload(**payload).model_dump()
    parsed["priorInvoices"][0]["number"] = "<b>x</b>"
    raw = render_html(parsed)
    assert "&lt;b&gt;x&lt;/b&gt;" in raw
    assert "<b>x</b>" not in raw


PAYMENT_MENTIONS = {
    "fr": (
        "En cas de retard de paiement, pénalités au taux de trois fois le taux d'intérêt légal.",
        "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €.",
        "Pas d'escompte pour paiement anticipé.",
    ),
    "en": (
        "In case of late payment, penalties at three times the legal interest rate.",
        "Flat-rate indemnity for recovery costs in case of late payment: €40.",
        "No discount for early payment.",
    ),
}


@pytest.mark.parametrize("locale", ["fr", "en"])
def test_standard_invoice_shows_payment_mentions_in_document_locale(make_payload: Any, locale: str) -> None:
    html = _html({**make_payload("services"), "locale": locale})
    for mention in PAYMENT_MENTIONS[locale]:
        assert mention in html


@pytest.mark.parametrize("fixture_id", ["depot_paye", "avoir_services", "avoir_depot"])
@pytest.mark.parametrize("locale", ["fr", "en"])
def test_paid_deposit_and_credit_notes_omit_payment_mentions(make_payload: Any, fixture_id: str, locale: str) -> None:
    """D-17 : ni facture d'acompte encaissée ni avoir ne portent les mentions visibles (le CII les garde)."""
    html = _html({**make_payload(fixture_id), "locale": locale})
    for mention in PAYMENT_MENTIONS[locale]:
        assert mention not in html


@pytest.mark.parametrize("fixture_id", ["services", "solde_deux_taux", "client_public"])
def test_other_invoices_show_payment_mentions(make_payload: Any, fixture_id: str) -> None:
    html = _html(make_payload(fixture_id))
    for mention in PAYMENT_MENTIONS["fr"]:
        assert mention in html



CHORUS_LABELS = {
    "fr": ("Numéro d'engagement :", "Code service :"),
    "en": ("Commitment number:", "Service code:"),
}


@pytest.mark.parametrize("locale", ["fr", "en"])
def test_chorus_references_are_printed_in_the_header_in_document_locale(make_payload: Any, locale: str) -> None:
    payload = {**make_payload("client_public"), "locale": locale}
    payload.update({"buyerReference": "SERV-01", "orderReference": "EJ-2026-0042"})
    html = _html(payload)
    commitment, service = CHORUS_LABELS[locale]
    assert f"{commitment} EJ-2026-0042" in html
    assert f"{service} SERV-01" in html


@pytest.mark.parametrize("locale", ["fr", "en"])
def test_chorus_labels_are_absent_without_values(make_payload: Any, locale: str) -> None:
    html = _html({**make_payload("client_public"), "locale": locale})
    for label in CHORUS_LABELS[locale]:
        assert label not in html


def test_chorus_references_are_html_escaped(make_payload: Any) -> None:
    payload = make_payload("client_public")
    payload.update({"buyerReference": "<b>x</b>", "orderReference": "<i>y</i>"})
    raw = render_html(InvoicePayload(**payload).model_dump())
    assert "&lt;b&gt;x&lt;/b&gt;" in raw
    assert "&lt;i&gt;y&lt;/i&gt;" in raw
    assert "<b>x</b>" not in raw
    assert "<i>y</i>" not in raw
