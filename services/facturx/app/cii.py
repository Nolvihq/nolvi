"""Minimal EN16931 CII (Cross Industry Invoice) XML builder for the Wave 0 spike.

Maps a PRECOMPUTED invoice payload (all monetary values are strings from NestJS
decimal.js — never recomputed here) to a UN/CEFACT CII document at the EN16931
(Comfort) profile. This spike covers a single VAT group / NORMAL regime; Plan
03-04 generalises it to multi-rate and the FRANCHISE/INTRACOM regimes.

The XML must satisfy the EN16931 schematron (checked by factur-x with
`check_xsd=True`), so every mandatory business term (BR-* rules) is emitted:
seller legal id (BT-30 SIREN, BR-CO-26), seller/buyer postal country (BR-09/11),
one line (BG-25), one tax breakdown (BG-23), and the document monetary summation.
"""

from __future__ import annotations

from xml.sax.saxutils import escape

_NS = (
    'xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" '
    'xmlns:ram="urn:un:unece:uncefact:data:standard:'
    'ReusableAggregateBusinessInformationEntity:100" '
    'xmlns:udt="urn:un:unece:uncefact:data:standard:'
    'UnqualifiedDataType:100"'
)


def _party(party: dict, *, with_vat: bool) -> str:
    """Render a Seller/BuyerTradeParty block with legal id + postal address."""
    legal_org = ""
    if party.get("siren"):
        # BT-30 (seller) / BT-47 (buyer): SIREN under schemeID 0002.
        legal_org = (
            "<ram:SpecifiedLegalOrganization>"
            f'<ram:ID schemeID="0002">{escape(party["siren"])}</ram:ID>'
            "</ram:SpecifiedLegalOrganization>"
        )
    tax_reg = ""
    if with_vat and party.get("vatNumber"):
        # BT-31: seller VAT identifier.
        tax_reg = (
            "<ram:SpecifiedTaxRegistration>"
            f'<ram:ID schemeID="VA">{escape(party["vatNumber"])}</ram:ID>'
            "</ram:SpecifiedTaxRegistration>"
        )
    return (
        f"<ram:Name>{escape(party['name'])}</ram:Name>"
        f"{legal_org}"
        "<ram:PostalTradeAddress>"
        f"<ram:PostcodeCode>{escape(party.get('postalCode', ''))}</ram:PostcodeCode>"
        f"<ram:LineOne>{escape(party.get('street', ''))}</ram:LineOne>"
        f"<ram:CityName>{escape(party.get('city', ''))}</ram:CityName>"
        f"<ram:CountryID>{escape(party['country'])}</ram:CountryID>"
        "</ram:PostalTradeAddress>"
        f"{tax_reg}"
    )


def build_cii(payload: dict) -> bytes:
    """Build the EN16931 CII XML for a single-VAT-group invoice payload.

    All amounts are taken verbatim from the payload (BT strings). Returns UTF-8
    encoded XML bytes ready for `factur-x` embedding.
    """
    currency = payload["currency"]
    type_code = "381" if payload.get("docType") == "CREDIT_NOTE" else "380"
    tax = payload["vatSnapshot"]["tva"][0]

    lines_xml = ""
    for i, line in enumerate(payload["lines"], start=1):
        lines_xml += (
            "<ram:IncludedSupplyChainTradeLineItem>"
            "<ram:AssociatedDocumentLineDocument>"
            f"<ram:LineID>{i}</ram:LineID>"
            "</ram:AssociatedDocumentLineDocument>"
            "<ram:SpecifiedTradeProduct>"
            f"<ram:Name>{escape(line['description'])}</ram:Name>"
            "</ram:SpecifiedTradeProduct>"
            "<ram:SpecifiedLineTradeAgreement>"
            "<ram:NetPriceProductTradePrice>"
            f"<ram:ChargeAmount>{line['unitPrice']}</ram:ChargeAmount>"
            "</ram:NetPriceProductTradePrice>"
            "</ram:SpecifiedLineTradeAgreement>"
            "<ram:SpecifiedLineTradeDelivery>"
            f'<ram:BilledQuantity unitCode="C62">{line["quantity"]}</ram:BilledQuantity>'
            "</ram:SpecifiedLineTradeDelivery>"
            "<ram:SpecifiedLineTradeSettlement>"
            "<ram:ApplicableTradeTax>"
            "<ram:TypeCode>VAT</ram:TypeCode>"
            f"<ram:CategoryCode>{tax.get('category', 'S')}</ram:CategoryCode>"
            f"<ram:RateApplicablePercent>{line['vatRate']}</ram:RateApplicablePercent>"
            "</ram:ApplicableTradeTax>"
            "<ram:SpecifiedTradeSettlementLineMonetarySummation>"
            f"<ram:LineTotalAmount>{line['lineTotal']}</ram:LineTotalAmount>"
            "</ram:SpecifiedTradeSettlementLineMonetarySummation>"
            "</ram:SpecifiedLineTradeSettlement>"
            "</ram:IncludedSupplyChainTradeLineItem>"
        )

    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f"<rsm:CrossIndustryInvoice {_NS}>"
        "<rsm:ExchangedDocumentContext>"
        "<ram:GuidelineSpecifiedDocumentContextParameter>"
        "<ram:ID>urn:cen.eu:en16931:2017</ram:ID>"
        "</ram:GuidelineSpecifiedDocumentContextParameter>"
        "</rsm:ExchangedDocumentContext>"
        "<rsm:ExchangedDocument>"
        f"<ram:ID>{escape(payload['invoiceNumber'])}</ram:ID>"
        f"<ram:TypeCode>{type_code}</ram:TypeCode>"
        "<ram:IssueDateTime>"
        f'<udt:DateTimeString format="102">{payload["issuedAt"]}</udt:DateTimeString>'
        "</ram:IssueDateTime>"
        "</rsm:ExchangedDocument>"
        "<rsm:SupplyChainTradeTransaction>"
        f"{lines_xml}"
        "<ram:ApplicableHeaderTradeAgreement>"
        "<ram:SellerTradeParty>"
        f"{_party(payload['seller'], with_vat=True)}"
        "</ram:SellerTradeParty>"
        "<ram:BuyerTradeParty>"
        f"{_party(payload['buyer'], with_vat=False)}"
        "</ram:BuyerTradeParty>"
        "</ram:ApplicableHeaderTradeAgreement>"
        # ApplicableHeaderTradeDelivery is mandatory in the CII sequence (XSD) but
        # must NOT be empty (schematron R008). Fill it with the actual delivery
        # date (BT-72 = issue date for a service invoice) so it is non-empty and
        # EN16931-valid.
        "<ram:ApplicableHeaderTradeDelivery>"
        "<ram:ActualDeliverySupplyChainEvent>"
        "<ram:OccurrenceDateTime>"
        f'<udt:DateTimeString format="102">{payload["issuedAt"]}</udt:DateTimeString>'
        "</ram:OccurrenceDateTime>"
        "</ram:ActualDeliverySupplyChainEvent>"
        "</ram:ApplicableHeaderTradeDelivery>"
        "<ram:ApplicableHeaderTradeSettlement>"
        f"<ram:InvoiceCurrencyCode>{currency}</ram:InvoiceCurrencyCode>"
        "<ram:ApplicableTradeTax>"
        f"<ram:CalculatedAmount>{tax['amount']}</ram:CalculatedAmount>"
        "<ram:TypeCode>VAT</ram:TypeCode>"
        f"<ram:BasisAmount>{tax['base']}</ram:BasisAmount>"
        f"<ram:CategoryCode>{tax.get('category', 'S')}</ram:CategoryCode>"
        f"<ram:RateApplicablePercent>{tax['rate']}</ram:RateApplicablePercent>"
        "</ram:ApplicableTradeTax>"
        "<ram:SpecifiedTradeSettlementHeaderMonetarySummation>"
        f"<ram:LineTotalAmount>{payload['htTotal']}</ram:LineTotalAmount>"
        f"<ram:TaxBasisTotalAmount>{payload['htTotal']}</ram:TaxBasisTotalAmount>"
        f'<ram:TaxTotalAmount currencyID="{currency}">{payload["vatTotal"]}'
        "</ram:TaxTotalAmount>"
        f"<ram:GrandTotalAmount>{payload['ttcTotal']}</ram:GrandTotalAmount>"
        f"<ram:DuePayableAmount>{payload['ttcTotal']}</ram:DuePayableAmount>"
        "</ram:SpecifiedTradeSettlementHeaderMonetarySummation>"
        "</ram:ApplicableHeaderTradeSettlement>"
        "</rsm:SupplyChainTradeTransaction>"
        "</rsm:CrossIndustryInvoice>"
    ).encode("utf-8")
