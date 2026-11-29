"""FX-02 MANDATORY gate: XML totals reconcile to the NestJS snapshot at the cent.

For every regime fixture the CII produced by `build_cii_xml` is parsed back and
each monetary tag is compared, string for string, with the payload value that
NestJS computed once (decimal.js). Cent difference must be exactly 0. A source
gate (AST) additionally proves `app/cii.py` contains no monetary arithmetic.
"""

from __future__ import annotations

import ast
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from facturx import xml_check_schematron, xml_check_xsd
from lxml import etree

from app import cii
from app.cii import build_cii_xml, parse_cii
from app.models import InvoicePayload

NS = {
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
}
SETTLEMENT = "//ram:ApplicableHeaderTradeSettlement"
SUMMATION = SETTLEMENT + "/ram:SpecifiedTradeSettlementHeaderMonetarySummation"

EXPECTED_CATEGORY = {"NORMAL": "S", "FRANCHISE": "E", "INTRACOM": "AE"}


def _build(payload: dict[str, Any]) -> etree._Element:
    return parse_cii(build_cii_xml(InvoicePayload(**payload)))


def _text(root: etree._Element, xpath: str) -> str:
    found = root.xpath(xpath, namespaces=NS)
    assert len(found) == 1, f"{xpath}: expected exactly 1 match, got {len(found)}"
    return found[0].text


def _texts(root: etree._Element, xpath: str) -> list[str]:
    return [node.text for node in root.xpath(xpath, namespaces=NS)]


def test_reconciliation_document_totals_diff_zero(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    assert _text(root, SUMMATION + "/ram:LineTotalAmount") == regime_payload["htTotal"]
    assert _text(root, SUMMATION + "/ram:TaxBasisTotalAmount") == regime_payload["htTotal"]
    assert _text(root, SUMMATION + "/ram:TaxTotalAmount") == regime_payload["vatTotal"]
    assert _text(root, SUMMATION + "/ram:GrandTotalAmount") == regime_payload["ttcTotal"]
    assert _text(root, SUMMATION + "/ram:DuePayableAmount") == regime_payload["ttcTotal"]


def test_reconciliation_tax_total_carries_currency(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    node = root.xpath(SUMMATION + "/ram:TaxTotalAmount", namespaces=NS)[0]
    assert node.get("currencyID") == "EUR"


def test_reconciliation_tax_groups_diff_zero(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    snapshot = regime_payload["vatSnapshot"]
    group_path = SETTLEMENT + "/ram:ApplicableTradeTax"
    bases = _texts(root, group_path + "/ram:BasisAmount")
    amounts = _texts(root, group_path + "/ram:CalculatedAmount")

    if snapshot["regime"] == "NORMAL":
        assert bases == [g["base"] for g in snapshot["tva"]]
        assert amounts == [g["amount"] for g in snapshot["tva"]]
        rates = [float(r) for r in _texts(root, group_path + "/ram:RateApplicablePercent")]
        assert rates == [float(g["rate"]) for g in snapshot["tva"]]
    else:
        # Zero-rate regimes: one group, base = htTotal verbatim (never divided), tax 0.00.
        assert bases == [regime_payload["htTotal"]]
        assert amounts == ["0.00"]
        assert _texts(root, group_path + "/ram:RateApplicablePercent") == ["0"]


def test_reconciliation_group_sums_equal_document_totals(regime_payload: dict[str, Any]) -> None:
    """Cent diff = 0 between the XML groups and the XML document totals."""
    root = _build(regime_payload)
    group_path = SETTLEMENT + "/ram:ApplicableTradeTax"
    tax = sum(Decimal(t) for t in _texts(root, group_path + "/ram:CalculatedAmount"))
    basis = sum(Decimal(t) for t in _texts(root, group_path + "/ram:BasisAmount"))
    lines = sum(
        Decimal(t)
        for t in _texts(root, "//ram:IncludedSupplyChainTradeLineItem//ram:LineTotalAmount")
    )
    assert tax - Decimal(_text(root, SUMMATION + "/ram:TaxTotalAmount")) == 0
    assert basis - Decimal(_text(root, SUMMATION + "/ram:TaxBasisTotalAmount")) == 0
    assert lines - Decimal(_text(root, SUMMATION + "/ram:LineTotalAmount")) == 0
    grand = Decimal(_text(root, SUMMATION + "/ram:TaxBasisTotalAmount")) + Decimal(
        _text(root, SUMMATION + "/ram:TaxTotalAmount")
    )
    assert grand - Decimal(_text(root, SUMMATION + "/ram:GrandTotalAmount")) == 0


def test_category_codes_per_regime(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    expected = EXPECTED_CATEGORY[regime_payload["vatSnapshot"]["regime"]]
    header = _texts(root, SETTLEMENT + "/ram:ApplicableTradeTax/ram:CategoryCode")
    lines = _texts(root, "//ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:CategoryCode")
    assert header and set(header) == {expected}
    assert lines and set(lines) == {expected}


def test_exemption_reason_is_legal_mention(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    reasons = _texts(root, SETTLEMENT + "/ram:ApplicableTradeTax/ram:ExemptionReason")
    if regime_payload["vatSnapshot"]["regime"] == "NORMAL":
        assert reasons == []
    else:
        assert reasons == [regime_payload["vatSnapshot"]["legalMention"]]


def test_zero_rate_regimes_force_zero_line_rate(make_payload: Any) -> None:
    """A stale non-zero line rate must not leak into an exempt invoice (BR-E-05)."""
    for name in ("franchise", "intracom"):
        root = _build(make_payload(name))
        rates = _texts(
            root, "//ram:SpecifiedLineTradeSettlement/ram:ApplicableTradeTax/ram:RateApplicablePercent"
        )
        assert rates == ["0"]


def test_line_amounts_are_verbatim(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    items = "//ram:IncludedSupplyChainTradeLineItem"
    assert _texts(root, items + "//ram:LineTotalAmount") == [
        line["lineTotal"] for line in regime_payload["lines"]
    ]
    assert _texts(root, items + "//ram:ChargeAmount") == [
        line["unitPrice"] for line in regime_payload["lines"]
    ]
    assert _texts(root, items + "//ram:BilledQuantity") == [
        line["quantity"] for line in regime_payload["lines"]
    ]


def test_vat_snapshot_is_never_recomputed(make_payload: Any) -> None:
    """Deliberately inconsistent group numbers come out exactly as sent."""
    payload = make_payload("normal_mono")
    payload["vatSnapshot"]["tva"][0]["amount"] = "0.01"
    payload["vatSnapshot"]["tva"][0]["base"] = "7.00"
    payload["vatTotal"] = "0.01"
    root = _build(payload)
    group_path = SETTLEMENT + "/ram:ApplicableTradeTax"
    assert _texts(root, group_path + "/ram:CalculatedAmount") == ["0.01"]
    assert _texts(root, group_path + "/ram:BasisAmount") == ["7.00"]


def test_identity_and_header_mapping(regime_payload: dict[str, Any]) -> None:
    root = _build(regime_payload)
    seller = "//ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty"
    buyer = "//ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty"
    assert _text(root, "//rsm:ExchangedDocument/ram:ID") == regime_payload["invoiceNumber"]
    assert _text(root, "//rsm:ExchangedDocument/ram:TypeCode") == "380"
    assert _text(root, "//rsm:ExchangedDocument/ram:IssueDateTime/udt:DateTimeString") == "20260705"
    assert _text(root, SETTLEMENT + "/ram:InvoiceCurrencyCode") == "EUR"
    assert _text(root, SETTLEMENT + "/ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString") == "20260804"
    assert _text(root, seller + "/ram:Name") == regime_payload["seller"]["name"]
    assert (
        _text(root, seller + "/ram:SpecifiedLegalOrganization/ram:ID[@schemeID='0002']")
        == regime_payload["seller"]["siren"]
    )
    assert _text(root, seller + "/ram:PostalTradeAddress/ram:CountryID") == "FR"
    assert _text(root, buyer + "/ram:Name") == regime_payload["buyer"]["name"]
    assert (
        _text(root, buyer + "/ram:SpecifiedLegalOrganization/ram:ID[@schemeID='0002']")
        == regime_payload["buyer"]["siren"]
    )
    assert _text(root, buyer + "/ram:PostalTradeAddress/ram:CountryID") == regime_payload["buyer"]["country"]
    vat = regime_payload["seller"]["vatNumber"]
    found = _texts(root, seller + "/ram:SpecifiedTaxRegistration/ram:ID[@schemeID='VA']")
    assert found == ([vat] if vat else [])
    fiscal = _texts(root, seller + "/ram:SpecifiedTaxRegistration/ram:ID[@schemeID='FC']")
    is_franchise = regime_payload["vatSnapshot"]["regime"] == "FRANCHISE"
    assert fiscal == ([regime_payload["seller"]["siren"]] if is_franchise else [])


def test_credit_note_type_code(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["docType"] = "CREDIT_NOTE"
    assert _text(_build(payload), "//rsm:ExchangedDocument/ram:TypeCode") == "381"


def test_missing_due_date_omits_payment_terms(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["dueDate"] = None
    root = _build(payload)
    assert root.xpath("//ram:SpecifiedTradePaymentTerms", namespaces=NS) == []


def test_buyer_is_mandatory_for_en16931(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["buyer"] = None
    with pytest.raises(ValueError, match="buyer"):
        build_cii_xml(InvoicePayload(**payload))


def test_regime_fixtures_pass_en16931_schematron(regime_payload: dict[str, Any]) -> None:
    """The mapping is not just numerically faithful: the EN16931 rules accept it."""
    assert xml_check_schematron(build_cii_xml(InvoicePayload(**regime_payload))) is True


DEDUCTION_FIXTURE_IDS = ("normal_deposit_deduction", "normal_multi_deposit_deduction", "net_zero")


@pytest.mark.parametrize("fixture_id", DEDUCTION_FIXTURE_IDS)
def test_deposit_deduction_passes_xsd_and_en16931_schematron(make_payload: Any, fixture_id: str) -> None:
    """D-11 : quantite -1 / prix unitaire positif est valide (XSD + schematron EN16931), y compris net zero."""
    payload = make_payload(fixture_id)
    assert any(line["quantity"] == "-1" for line in payload["lines"])
    assert all(not line["unitPrice"].startswith("-") for line in payload["lines"])
    xml = build_cii_xml(InvoicePayload(**payload))
    assert xml_check_xsd(xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(xml) is True


def test_deposit_deduction_line_is_negative_quantity_positive_price(make_payload: Any) -> None:
    root = _build(make_payload("normal_deposit_deduction"))
    items = "//ram:IncludedSupplyChainTradeLineItem"
    assert _texts(root, items + "//ram:BilledQuantity") == ["1", "-1"]
    assert _texts(root, items + "//ram:ChargeAmount") == ["1000.00", "300.00"]
    assert _texts(root, items + "//ram:LineTotalAmount") == ["1000.00", "-300.00"]


def test_net_zero_invoice_keeps_its_vat_group(make_payload: Any) -> None:
    root = _build(make_payload("net_zero"))
    group_path = SETTLEMENT + "/ram:ApplicableTradeTax"
    assert _texts(root, group_path + "/ram:BasisAmount") == ["0.00"]
    assert _texts(root, group_path + "/ram:CalculatedAmount") == ["0.00"]
    assert _text(root, SUMMATION + "/ram:DuePayableAmount") == "0.00"


def test_negative_unit_price_is_rejected_by_br27(make_payload: Any) -> None:
    """Controle negatif : un prix unitaire < 0 viole BR-27 ; verrouille la convention qty -1 / prix positif."""
    payload = make_payload("normal_deposit_deduction")
    payload["lines"][1]["quantity"] = "1"
    payload["lines"][1]["unitPrice"] = "-300.00"
    xml = build_cii_xml(InvoicePayload(**payload))
    with pytest.raises(Exception, match="BR-27"):
        xml_check_schematron(xml)


def test_free_text_is_escaped_not_interpreted(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    hostile = '<![CDATA[x]]> &xxe; <!ENTITY a "b"> "q" \'s\' & <b>'
    payload["lines"][0]["description"] = hostile
    payload["buyer"]["name"] = hostile
    xml = build_cii_xml(InvoicePayload(**payload))
    assert b"<!ENTITY" not in xml
    assert b"<![CDATA[" not in xml
    root = parse_cii(xml)
    assert _text(root, "//ram:SpecifiedTradeProduct/ram:Name") == hostile
    assert _text(root, "//ram:BuyerTradeParty/ram:Name") == hostile


def test_output_has_no_doctype(regime_payload: dict[str, Any]) -> None:
    xml = build_cii_xml(InvoicePayload(**regime_payload))
    assert b"<!DOCTYPE" not in xml
    assert xml.startswith(b"<?xml")


def test_parse_cii_does_not_resolve_entities(tmp_path: Path) -> None:
    """XXE guard: the hardened parser never expands external or internal entities."""
    secret = tmp_path / "secret.txt"
    secret.write_text("TOP-SECRET", encoding="utf-8")
    evil = (
        f'<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "{secret.as_uri()}">]><r>&x;</r>'
    ).encode()
    root = parse_cii(evil)
    assert "TOP-SECRET" not in etree.tostring(root, encoding="unicode")
    assert (root.text or "") == ""


def test_cii_source_has_no_monetary_arithmetic() -> None:
    """T-3-11 gate: no Decimal/round/float call and no arithmetic operator in cii.py."""
    tree = ast.parse(Path(cii.__file__).read_text(encoding="utf-8"))
    forbidden_ops = (ast.Div, ast.Mult, ast.FloorDiv, ast.Mod, ast.Pow, ast.Sub)
    offenders: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.BinOp) and isinstance(node.op, forbidden_ops):
            offenders.append(f"line {node.lineno}: operator {type(node.op).__name__}")
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id in {"Decimal", "round", "float", "int", "sum", "abs"}:
                offenders.append(f"line {node.lineno}: call {node.func.id}()")
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [alias.name for alias in node.names]
            module = getattr(node, "module", "") or ""
            if "decimal" in names or module == "decimal":
                offenders.append(f"line {node.lineno}: imports decimal")
    assert not offenders, offenders


def test_cii_source_disables_entity_resolution() -> None:
    assert "resolve_entities=False" in Path(cii.__file__).read_text(encoding="utf-8")


PAYMENT_NOTE_CODES = {"PMT", "PMD", "AAB"}


@pytest.mark.parametrize(
    "fixture_id",
    ["services", "depot_paye", "avoir_services", "avoir_depot", "solde_deux_taux"],
)
def test_cii_keeps_payment_notes_on_every_document_type(make_payload: Any, fixture_id: str) -> None:
    """D-17 révisé le 2026-11-26 : le CII garde PMT, PMD et AAB sur tout document (380, 386, 381, 503).

    Le schematron DGFiP (BR-FR-05) échoue sans ces trois notes. Seules les mentions visibles du PDF
    sont conditionnelles (ni sur un acompte encaissé, ni sur un avoir) : cette garde échoue si un CII perd une note.
    """
    root = _build(make_payload(fixture_id))
    codes = set(_texts(root, "//rsm:ExchangedDocument/ram:IncludedNote/ram:SubjectCode"))
    assert PAYMENT_NOTE_CODES <= codes

