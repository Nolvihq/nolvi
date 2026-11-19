"""TS -> Python contract fixture.

Référence partagée : packages/invoicing/src/facturx-contract.spec.ts (plan 02-05) compare la
sortie de toFacturxPayload à ce fichier. Modifier ce JSON = modifier le contrat.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from facturx import xml_check_schematron, xml_check_xsd
from lxml import etree

from app.cii import build_cii_xml, parse_cii
from app.models import InvoicePayload

FIXTURE = Path(__file__).parent / "fixtures" / "contract_payload.json"
NS = {
    "rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
    "ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
}
SELLER = "//ram:ApplicableHeaderTradeAgreement/ram:SellerTradeParty"
BUYER = "//ram:ApplicableHeaderTradeAgreement/ram:BuyerTradeParty"


# Phase-3 fields that are still at their neutral value are left out of the comparison: the TS mapper and this
# fixture only learn them in plan 03-04, which deletes this helper and adds the five keys to the JSON.
_PHASE3_NEUTRAL: dict[str, Any] = {
    "billingRole": "STANDARD",
    "priorInvoices": [],
    "paidAmount": None,
    "duePayableAmount": None,
    "deposit": None,
}


def _dump(payload: InvoicePayload) -> dict[str, Any]:
    dumped = payload.model_dump(mode="json")
    return {k: v for k, v in dumped.items() if k not in _PHASE3_NEUTRAL or v != _PHASE3_NEUTRAL[k]}


@pytest.fixture(scope="module")
def contract() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def contract_xml(contract: dict[str, Any]) -> bytes:
    return build_cii_xml(InvoicePayload(**contract))


def _id(root: etree._Element, xpath: str) -> tuple[str, str | None]:
    found = root.xpath(xpath, namespaces=NS)
    assert len(found) == 1, f"{xpath}: expected exactly 1 match, got {len(found)}"
    return found[0].text, found[0].get("schemeID")


def test_contract_round_trips_exactly(contract: dict[str, Any]) -> None:
    # extra="ignore" would drop a misnamed key; a declared field missing from the JSON would appear.
    assert _dump(InvoicePayload(**contract)) == contract


def test_contract_matches_reference_builder(contract: dict[str, Any], make_payload: Any) -> None:
    assert _dump(InvoicePayload(**make_payload("contract_reference"))) == contract


def test_contract_xml_carries_reform_fields(contract_xml: bytes) -> None:
    root = parse_cii(contract_xml)
    assert _id(root, SELLER + "/ram:GlobalID") == ("55210055400005", "0009")
    assert _id(root, SELLER + "/ram:SpecifiedLegalOrganization/ram:ID") == ("552100554", "0002")
    assert _id(root, SELLER + "/ram:URIUniversalCommunication/ram:URIID") == ("552100554_FACT", "0225")
    assert _id(root, BUYER + "/ram:GlobalID") == ("73282932000009", "0009")
    assert _id(root, BUYER + "/ram:SpecifiedLegalOrganization/ram:ID") == ("732829320", "0002")
    assert _id(root, BUYER + "/ram:URIUniversalCommunication/ram:URIID") == ("732829320", "0225")
    bt23 = root.xpath("//ram:BusinessProcessSpecifiedDocumentContextParameter/ram:ID", namespaces=NS)
    assert [n.text for n in bt23] == ["M1"]
    assert len(root.xpath("//ram:ShipToTradeParty/ram:PostalTradeAddress", namespaces=NS)) == 1
    due = root.xpath("//ram:ApplicableHeaderTradeSettlement/ram:ApplicableTradeTax/ram:DueDateTypeCode", namespaces=NS)
    assert [n.text for n in due] == ["5"]


@pytest.mark.parametrize("check_option", ["base", "fr-ctc"])
def test_contract_xml_passes_xsd_and_schematron(contract_xml: bytes, check_option: str) -> None:
    assert xml_check_xsd(contract_xml, flavor="factur-x", level="en16931") is True
    assert xml_check_schematron(contract_xml, check_option=check_option) is True
