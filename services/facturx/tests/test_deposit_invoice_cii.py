"""Phase 3 documents in the CII XML: acompte payé (386), solde après acompte (380 + x4), avoirs (503 / 381).

Each document shape is checked on its business terms (BT-3, BT-23, BT-9, BT-113, BT-115, BG-3), then
against the XSD, the EN16931 schematron (`base`) and the French CTC schematron (`fr-ctc`).
The counter-tests prove the forbidden combinations (C-07) are refused by the schematron, not just
avoided by the builder. The model tests cover `_role_is_consistent` (strings only, no arithmetic).
"""

from __future__ import annotations

import copy
from typing import Any

import pytest
from facturx import xml_check_schematron, xml_check_xsd
from lxml import etree
from pydantic import ValidationError

from app.cii import build_cii_xml, parse_cii
from app.models import InvoicePayload

NS = {
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
    "qdt": "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
}
BT3 = "//rsm:ExchangedDocument/ram:TypeCode"
BT23 = "//rsm:ExchangedDocumentContext/ram:BusinessProcessSpecifiedDocumentContextParameter/ram:ID"
SETTLEMENT = "//ram:ApplicableHeaderTradeSettlement"
SUMMATION = SETTLEMENT + "/ram:SpecifiedTradeSettlementHeaderMonetarySummation"
BT9 = SETTLEMENT + "/ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString"
BT8 = SETTLEMENT + "/ram:ApplicableTradeTax/ram:DueDateTypeCode"
BG3 = SETTLEMENT + "/ram:InvoiceReferencedDocument"

# fixture id -> (BT-3, BT-23)
VALID_DOCUMENTS = {
    "depot_paye": ("386", "S2"),
    "depot_paye_debits": ("386", "S2"),
    "solde_deux_taux": ("380", "S4"),
    "solde_plafonne": ("380", "S4"),
    "solde_reste": ("380", "S4"),
    "solde_net_zero": ("380", "S4"),
    "solde_historique": ("380", "S4"),
    "solde_mixte": ("380", "S4"),
    "solde_centime": ("380", "S4"),
    "avoir_depot": ("503", "S1"),
    "avoir_solde": ("381", "S4"),
    "avoir_services": ("381", "S1"),
}
BETA_CASES = [name for name in VALID_DOCUMENTS if name.startswith("solde_")]


def _xml(payload: dict[str, Any]) -> bytes:
    return build_cii_xml(InvoicePayload(**payload))


def _texts(root: etree._Element, xpath: str) -> list[str]:
    return [node.text for node in root.xpath(xpath, namespaces=NS)]


def _text(root: etree._Element, xpath: str) -> str:
    found = _texts(root, xpath)
    assert len(found) == 1, f"{xpath}: expected exactly 1 match, got {len(found)}"
    return found[0]


def _with_text(xml: bytes, xpath: str, value: str) -> bytes:
    root = parse_cii(xml)
    root.xpath(xpath, namespaces=NS)[0].text = value
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8")


@pytest.mark.parametrize("fixture_id", VALID_DOCUMENTS)
def test_document_is_valid_xsd_base_and_fr_ctc(make_payload: Any, fixture_id: str) -> None:
    xml = _xml(make_payload(fixture_id))
    assert xml_check_xsd(xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(xml, check_option="base") is True
    assert xml_check_schematron(xml, check_option="fr-ctc") is True


@pytest.mark.parametrize(("fixture_id", "expected"), VALID_DOCUMENTS.items())
def test_type_code_and_framework_follow_the_role(
    make_payload: Any, fixture_id: str, expected: tuple[str, str]
) -> None:
    root = parse_cii(_xml(make_payload(fixture_id)))
    assert (_text(root, BT3), _text(root, BT23)) == expected


@pytest.mark.parametrize(("category", "prefix"), [("GOODS", "B"), ("SERVICES", "S"), ("MIXED", "M")])
def test_deposit_framework_prefix_follows_the_category(make_payload: Any, category: str, prefix: str) -> None:
    payload = make_payload("depot_paye")
    payload["operationCategory"] = category
    root = parse_cii(_xml(payload))
    assert (_text(root, BT3), _text(root, BT23)) == ("386", prefix + "2")


def test_paid_deposit_amounts_and_collection_date(make_payload: Any) -> None:
    payload = make_payload("depot_paye")
    root = parse_cii(_xml(payload))
    assert _text(root, SUMMATION + "/ram:GrandTotalAmount") == "600.00"  # BT-112
    assert _text(root, SUMMATION + "/ram:TotalPrepaidAmount") == "600.00"  # BT-113 = BT-112
    assert _text(root, SUMMATION + "/ram:DuePayableAmount") == "0.00"  # BT-115
    assert _text(root, BT9) == "20260701"  # collection date, earlier than BT-2 (20260705)
    assert _text(root, "//ram:IssueDateTime/udt:DateTimeString") == "20260705"
    summation = [etree.QName(c).localname for c in root.xpath(SUMMATION, namespaces=NS)[0]]
    assert summation[-3:] == ["GrandTotalAmount", "TotalPrepaidAmount", "DuePayableAmount"]


def test_paid_deposit_due_date_comes_from_the_collection_not_from_the_payload_due_date(make_payload: Any) -> None:
    payload = make_payload("depot_paye")
    payload["dueDate"] = "2026-08-04"
    assert _text(parse_cii(_xml(payload)), BT9) == "20260701"


def test_deposit_under_debits_option_uses_72_and_other_documents_keep_5(make_payload: Any) -> None:
    assert _texts(parse_cii(_xml(make_payload("depot_paye_debits"))), BT8) == ["72"]
    assert _texts(parse_cii(_xml(make_payload("depot_paye"))), BT8) == []
    standard = make_payload("mixte_debits")
    assert _texts(parse_cii(_xml(standard)), BT8) == ["5"]
    balance = make_payload("solde_historique")
    balance["vatOnDebitsApplies"] = True
    assert _texts(parse_cii(_xml(balance)), BT8) == ["5"]


@pytest.mark.parametrize("fixture_id", BETA_CASES)
def test_balance_has_no_bt113_and_bt115_equals_bt112(make_payload: Any, fixture_id: str) -> None:
    payload = make_payload(fixture_id)
    root = parse_cii(_xml(payload))
    assert _texts(root, SUMMATION + "/ram:TotalPrepaidAmount") == []
    assert _text(root, SUMMATION + "/ram:GrandTotalAmount") == payload["ttcTotal"]
    assert _text(root, SUMMATION + "/ram:DuePayableAmount") == payload["ttcTotal"]


@pytest.mark.parametrize(
    ("fixture_id", "references"),
    [
        ("solde_deux_taux", [("FA-2026-0001", "20261101"), ("FA-2026-0002", "20261105")]),
        ("solde_plafonne", [("FA-2026-0001", "20261101")]),
        ("solde_net_zero", [("FA-2026-0001", "20261101"), ("FA-2026-0002", "20261105")]),
        ("solde_historique", []),  # D-18: a historic deposit has no number, so no BG-3
        ("solde_mixte", [("FA-2026-0001", "20261101")]),
        ("avoir_depot", [("FA-2026-0010", "20260705")]),
        ("avoir_solde", [("FA-2026-0100", "20261120")]),
    ],
)
def test_one_bg3_per_prior_invoice_in_order(
    make_payload: Any, fixture_id: str, references: list[tuple[str, str]]
) -> None:
    root = parse_cii(_xml(make_payload(fixture_id)))
    ids = _texts(root, BG3 + "/ram:IssuerAssignedID")
    dates = _texts(root, BG3 + "/ram:FormattedIssueDateTime/qdt:DateTimeString")
    assert list(zip(ids, dates, strict=True)) == references
    date_nodes = root.xpath(BG3 + "/ram:FormattedIssueDateTime/qdt:DateTimeString", namespaces=NS)
    assert {node.get("format") for node in date_nodes} <= {"102"}


def test_bg3_follows_the_header_summation_in_the_xsd_sequence(make_payload: Any) -> None:
    root = parse_cii(_xml(make_payload("solde_deux_taux")))
    tags = [etree.QName(c).localname for c in root.xpath(SETTLEMENT, namespaces=NS)[0]]
    assert tags[-3:] == [
        "SpecifiedTradeSettlementHeaderMonetarySummation",
        "InvoiceReferencedDocument",
        "InvoiceReferencedDocument",
    ]


def test_credit_note_standard_with_bg3_is_valid_in_fr_ctc(make_payload: Any) -> None:
    xml = _xml(make_payload("avoir_services"))
    assert xml_check_schematron(xml, check_option="fr-ctc") is True
    assert len(parse_cii(xml).xpath(BG3, namespaces=NS)) == 1


def test_payload_without_new_fields_keeps_the_previous_xml(make_payload: Any) -> None:
    xml = _xml(make_payload("services"))
    assert b"TotalPrepaidAmount" not in xml
    assert b"InvoiceReferencedDocument" not in xml
    assert b"xmlns:qdt" not in xml
    root = parse_cii(xml)
    assert _text(root, BT3) == "380"
    assert _text(root, BT23) == "S1"
    assert _text(root, BT9) == "20260804"
    assert _text(root, SUMMATION + "/ram:DuePayableAmount") == "119.94"


def test_forced_386_with_s4_fails_br_fr_co_08(make_payload: Any) -> None:
    xml = _with_text(_xml(make_payload("solde_historique")), BT3, "386")
    with pytest.raises(Exception, match="BR-FR-CO-08"):
        xml_check_schematron(xml, check_option="fr-ctc")


def test_forced_503_with_s2_fails_br_fr_co_09(make_payload: Any) -> None:
    xml = _with_text(_xml(make_payload("avoir_depot")), BT23, "S2")
    with pytest.raises(Exception, match="BR-FR-CO-09"):
        xml_check_schematron(xml, check_option="fr-ctc")


# --- boundary model: _role_is_consistent (strings only, no arithmetic) ---------------------------------


def _mutated(make_payload: Any, fixture_id: str, **changes: Any) -> dict[str, Any]:
    payload = make_payload(fixture_id)
    for key, value in changes.items():
        if value is None:
            payload.pop(key, None)
        else:
            payload[key] = value
    return payload


@pytest.mark.parametrize(
    "changes",
    [
        {"paidAmount": None},
        {"paidAmount": "599.99"},
        {"duePayableAmount": "1.00"},
        {"duePayableAmount": "600.00"},
        {"deposit": None},
    ],
)
def test_deposit_paid_inconsistencies_are_rejected(make_payload: Any, changes: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        InvoicePayload(**_mutated(make_payload, "depot_paye", **changes))


@pytest.mark.parametrize("fixture_id", ["solde_historique", "services", "avoir_depot"])
def test_paid_amount_on_another_role_is_rejected(make_payload: Any, fixture_id: str) -> None:
    payload = make_payload(fixture_id)
    payload["paidAmount"] = payload["ttcTotal"]
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_role_needs_an_operation_category(make_payload: Any) -> None:
    payload = make_payload("solde_historique")
    payload["operationCategory"] = None
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


@pytest.mark.parametrize(
    ("doc_type", "role"),
    [
        ("INVOICE", "DEPOSIT_CREDIT_NOTE"),
        ("CREDIT_NOTE", "DEPOSIT_PAID"),
    ],
)
def test_role_and_doc_type_must_form_a_known_pair(make_payload: Any, doc_type: str, role: str) -> None:
    payload = make_payload("solde_historique")
    payload.update({"docType": doc_type, "billingRole": role})
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


@pytest.mark.parametrize("number", ["F" * 36, "FA 2026-0001", "FA-2026-0001\n", "FAé", ""])
def test_prior_invoice_number_follows_br_fr_01_02(make_payload: Any, number: str) -> None:
    payload = make_payload("solde_plafonne")
    payload["priorInvoices"][0]["number"] = number
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_prior_invoice_number_of_35_characters_is_accepted(make_payload: Any) -> None:
    payload = make_payload("solde_plafonne")
    payload["priorInvoices"][0]["number"] = "F" * 35
    assert InvoicePayload(**payload).priorInvoices[0].number == "F" * 35


def test_prior_invoice_and_deposit_dates_are_normalised_to_102(make_payload: Any) -> None:
    payload = copy.deepcopy(make_payload("depot_paye"))
    payload["priorInvoices"] = [{"number": "FA-2026-0001", "issuedAt": "2026-07-05T09:30:00.000Z"}]
    parsed = InvoicePayload(**payload)
    assert parsed.priorInvoices[0].issuedAt == "20260705"
    assert parsed.deposit is not None
    assert parsed.deposit.collectedAt == "20260701"


def test_payload_without_new_fields_defaults_to_standard(make_payload: Any) -> None:
    parsed = InvoicePayload(**make_payload("services"))
    assert parsed.billingRole == "STANDARD"
    assert parsed.priorInvoices == []
    assert (parsed.paidAmount, parsed.duePayableAmount, parsed.deposit) == (None, None, None)
