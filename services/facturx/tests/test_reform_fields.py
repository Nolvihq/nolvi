"""Phase 2 reform fields in the CII XML: BT-8/23/29/30/34/46/47/49, BG-15, payment notes.

Each new field has an XPath test (the models use `extra="ignore"`: a misnamed key would
silently vanish), then XSD + EN16931 schematron (`base`) + French CTC schematron (`fr-ctc`).
"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError
from facturx import xml_check_schematron, xml_check_xsd
from lxml import etree

from app.cii import build_cii_xml, parse_cii
from app.models import InvoicePayload
from tests.conftest import REFORM_FIXTURE_IDS

NS = {
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
    "udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
}
SELLER = "//ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty"
BUYER = "//ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty"
DELIVERY = "//ram:ApplicableHeaderTradeDelivery"
HEADER_TAX = "//ram:ApplicableHeaderTradeSettlement/ram:ApplicableTradeTax"
BT23 = "//rsm:ExchangedDocumentContext/ram:BusinessProcessSpecifiedDocumentContextParameter/ram:ID"


def _xml(payload: dict[str, Any]) -> bytes:
    return build_cii_xml(InvoicePayload(**payload))


def _build(payload: dict[str, Any]) -> etree._Element:
    return parse_cii(_xml(payload))


def _one(root: etree._Element, xpath: str) -> etree._Element:
    found = root.xpath(xpath, namespaces=NS)
    assert len(found) == 1, f"{xpath}: expected exactly 1 match, got {len(found)}"
    return found[0]


def _text(root: etree._Element, xpath: str) -> str:
    return _one(root, xpath).text


def _children_tags(root: etree._Element, xpath: str) -> list[str]:
    return [etree.QName(child).localname for child in _one(root, xpath)]


def test_services_identifiers_and_category(make_payload: Any) -> None:
    root = _build(make_payload("services"))
    assert _text(root, BT23) == "S1"
    gid = _one(root, SELLER + "/ram:GlobalID")
    assert (gid.text, gid.get("schemeID")) == ("91234567800003", "0009")
    legal = _one(root, SELLER + "/ram:SpecifiedLegalOrganization/ram:ID")
    assert (legal.text, legal.get("schemeID")) == ("912345678", "0002")
    uri = _one(root, SELLER + "/ram:URIUniversalCommunication/ram:URIID")
    assert (uri.text, uri.get("schemeID")) == ("912345678", "0225")
    buyer_legal = _one(root, BUYER + "/ram:SpecifiedLegalOrganization/ram:ID")
    assert (buyer_legal.text, buyer_legal.get("schemeID")) == ("852147963", "0002")
    buyer_uri = _one(root, BUYER + "/ram:URIUniversalCommunication/ram:URIID")
    assert (buyer_uri.text, buyer_uri.get("schemeID")) == ("852147963", "0225")
    assert root.xpath(BUYER + "/ram:GlobalID", namespaces=NS) == []
    assert root.xpath(HEADER_TAX + "/ram:DueDateTypeCode", namespaces=NS) == []
    assert root.xpath(DELIVERY + "/ram:ShipToTradeParty", namespaces=NS) == []


def test_payment_notes_aab_pmd_pmt(make_payload: Any) -> None:
    root = _build(make_payload("services"))
    codes = [n.text for n in root.xpath("//rsm:ExchangedDocument/ram:IncludedNote/ram:SubjectCode", namespaces=NS)]
    assert codes == ["AAB", "PMD", "PMT"]
    note = _one(root, "//rsm:ExchangedDocument/ram:IncludedNote[1]")
    assert [etree.QName(c).localname for c in note] == ["Content", "SubjectCode"]


def test_biens_livraison_category_and_delivery_address(make_payload: Any) -> None:
    root = _build(make_payload("biens_livraison"))
    assert _text(root, BT23) == "B1"
    assert _children_tags(root, DELIVERY)[0] == "ShipToTradeParty"
    assert _text(root, DELIVERY + "/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:CountryID") == "FR"
    assert _text(root, DELIVERY + "/ram:ShipToTradeParty/ram:PostalTradeAddress/ram:CityName") == "Marseille"


def test_mixte_debits_category_and_due_date_type(make_payload: Any) -> None:
    root = _build(make_payload("mixte_debits"))
    assert _text(root, BT23) == "M1"
    codes = [n.text for n in root.xpath(HEADER_TAX + "/ram:DueDateTypeCode", namespaces=NS)]
    assert codes == ["5"]


@pytest.mark.parametrize("flag", [False, None])
def test_no_due_date_type_without_flag(make_payload: Any, flag: bool | None) -> None:
    payload = make_payload("mixte_debits")
    if flag is None:
        del payload["vatOnDebitsApplies"]
    else:
        payload["vatOnDebitsApplies"] = flag
    assert _build(payload).xpath(HEADER_TAX + "/ram:DueDateTypeCode", namespaces=NS) == []


def test_no_category_means_no_bt23(make_payload: Any) -> None:
    root = _build(make_payload("normal_mono"))
    assert root.xpath(BT23, namespaces=NS) == []


def test_client_public_siret_is_first_buyer_child(make_payload: Any) -> None:
    root = _build(make_payload("client_public"))
    gid = _one(root, BUYER + "/ram:GlobalID")
    assert (gid.text, gid.get("schemeID")) == ("73282932000009", "0009")
    assert _children_tags(root, BUYER)[0] == "GlobalID"


def test_client_etranger_has_no_french_identifiers(make_payload: Any) -> None:
    root = _build(make_payload("client_etranger"))
    assert root.xpath(BUYER + "/ram:SpecifiedLegalOrganization", namespaces=NS) == []
    assert root.xpath(BUYER + "/ram:URIUniversalCommunication", namespaces=NS) == []
    assert root.xpath(BUYER + "/ram:GlobalID", namespaces=NS) == []


def test_element_order_follows_xsd(make_payload: Any) -> None:
    root = _build(make_payload("contract_reference"))
    seller = _children_tags(root, SELLER)
    assert seller == [
        "GlobalID",
        "Name",
        "SpecifiedLegalOrganization",
        "PostalTradeAddress",
        "URIUniversalCommunication",
        "SpecifiedTaxRegistration",
    ]
    buyer = _children_tags(root, BUYER)
    assert buyer.index("URIUniversalCommunication") == buyer.index("PostalTradeAddress") + 1
    assert _children_tags(root, DELIVERY) == ["ShipToTradeParty", "ActualDeliverySupplyChainEvent"]
    tax = _children_tags(root, HEADER_TAX)
    assert tax.index("DueDateTypeCode") == tax.index("RateApplicablePercent") - 1
    context = _children_tags(root, "//rsm:ExchangedDocumentContext")
    assert context == [
        "BusinessProcessSpecifiedDocumentContextParameter",
        "GuidelineSpecifiedDocumentContextParameter",
    ]


@pytest.mark.parametrize("fixture_id", REFORM_FIXTURE_IDS)
def test_reform_fixtures_pass_xsd_and_base_schematron(make_payload: Any, fixture_id: str) -> None:
    xml = _xml(make_payload(fixture_id))
    assert xml_check_xsd(xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(xml, check_option="base") is True


@pytest.mark.parametrize("fixture_id", ["services", "biens_livraison", "mixte_debits", "client_public"])
def test_french_invoices_pass_fr_ctc_schematron(make_payload: Any, fixture_id: str) -> None:
    assert xml_check_schematron(_xml(make_payload(fixture_id)), check_option="fr-ctc") is True


def test_credit_note_passes_xsd_and_base_schematron(make_payload: Any) -> None:
    xml = _xml(make_payload("avoir_services"))
    assert xml_check_xsd(xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(xml, check_option="base") is True


def test_credit_note_passes_fr_ctc_schematron(make_payload: Any) -> None:
    assert xml_check_schematron(_xml(make_payload("avoir_services")), check_option="fr-ctc") is True


AGREEMENT = "//ram:ApplicableHeaderTradeAgreement"
BT10 = AGREEMENT + "/ram:BuyerReference"
BT13 = AGREEMENT + "/ram:BuyerOrderReferencedDocument/ram:IssuerAssignedID"


def _chorus_payload(make_payload: Any) -> dict[str, Any]:
    payload = make_payload("client_public")
    payload["buyerReference"] = "SERV-01"
    payload["orderReference"] = "EJ-2026-0042"
    return payload


def test_chorus_references_bt10_and_bt13(make_payload: Any) -> None:
    root = _build(_chorus_payload(make_payload))
    assert _text(root, BT10) == "SERV-01"
    assert _text(root, BT13) == "EJ-2026-0042"
    tags = _children_tags(root, AGREEMENT)
    assert tags[0] == "BuyerReference"
    assert tags.index("BuyerOrderReferencedDocument") == tags.index("BuyerTradeParty") + 1


def test_chorus_references_pass_xsd_base_and_fr_ctc(make_payload: Any) -> None:
    xml = _xml(_chorus_payload(make_payload))
    assert xml_check_xsd(xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(xml, check_option="base") is True
    assert xml_check_schematron(xml, check_option="fr-ctc") is True


def test_chorus_references_absent_by_default(make_payload: Any) -> None:
    root = _build(make_payload("client_public"))
    assert root.xpath(BT10, namespaces=NS) == []
    assert root.xpath(AGREEMENT + "/ram:BuyerOrderReferencedDocument", namespaces=NS) == []


@pytest.mark.parametrize("field", ["buyerReference", "orderReference"])
def test_chorus_reference_with_control_character_is_refused(make_payload: Any, field: str) -> None:
    payload = make_payload("client_public")
    payload[field] = "EJ-1"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


# Sondes des règles de pré-validation de 07-01 (D-07) : chaque règle reflète un vrai rejet des validateurs.
# Données synthétiques de conftest uniquement, jamais de point de validation distant.
def test_probe_r4_invoice_without_line_is_rejected_by_the_model(make_payload: Any) -> None:
    """R4 : une facture sans ligne échoue dès le modèle pydantic (lines: min_length=1)."""
    with pytest.raises(ValidationError, match="lines"):
        InvoicePayload(**{**make_payload("services"), "lines": []})


def test_probe_r5_normal_seller_without_vat_number_fails_base_schematron(make_payload: Any) -> None:
    """R5 : vendeur NORMAL sans numéro de TVA, ligne en catégorie S, rejet BR-S-02 du schematron de base."""
    payload = make_payload("services")
    payload["seller"] = {**payload["seller"], "vatNumber": None}
    with pytest.raises(Exception, match="BR-S-02"):
        xml_check_schematron(_xml(payload), check_option="base")


def test_probe_r9_due_date_before_issue_date_fails_fr_ctc_schematron(make_payload: Any) -> None:
    """R9 : échéance antérieure à l'émission, rejet BR-FR-CO-07 du schematron français."""
    payload = make_payload("services")
    assert payload["issuedAt"] > "2026-07-01"
    payload["dueDate"] = "2026-07-01T00:00:00.000Z"
    with pytest.raises(Exception, match="BR-FR-CO-07"):
        xml_check_schematron(_xml(payload), check_option="fr-ctc")


@pytest.mark.parametrize("check_option", ["base", "fr-ctc"])
def test_probe_r8_missing_due_date_passes_both_schematrons(make_payload: Any, check_option: str) -> None:
    """R8 : l'échéance absente ne fait échouer aucun validateur, donc règle légale et non règle PA."""
    payload = make_payload("services")
    payload["dueDate"] = None
    assert xml_check_schematron(_xml(payload), check_option=check_option) is True

