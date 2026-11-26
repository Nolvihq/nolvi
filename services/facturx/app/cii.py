"""EN16931 (Comfort) CII XML builder — verbatim mapping, zero monetary arithmetic.

NestJS computes every amount once (decimal.js, ROUND_HALF_UP per rate group) and
freezes it in `vatSnapshot`. This module only COPIES those strings into the
matching business terms (FX-02, T-3-11):

    tva[i].base   -> BT-116 BasisAmount        htTotal  -> BT-109 TaxBasisTotalAmount
    tva[i].amount -> BT-117 CalculatedAmount   vatTotal -> BT-110 TaxTotalAmount
    tva[i].rate   -> BT-119 RateApplicable%    ttcTotal -> BT-112 GrandTotal, BT-115 DuePayable

Reform fields (phase 2): SIRET BT-29/BT-46 (GlobalID 0009), SIREN BT-30/BT-47 (0002), routing
address BT-34/BT-49 (URIID 0225), framework BT-23 (B1/S1/M1), delivery address BG-15, VAT-on-debits
BT-8 (DueDateTypeCode 5, only when the payload says so) and the three payment notes (AAB/PMD/PMT).

Deposit documents (phase 3): `billingRole` picks BT-3 (386 paid deposit, 503 deposit credit note) and the
BT-23 suffix (2 deposit, 4 balance after deposit); `paidAmount` is BT-113, `duePayableAmount` BT-115,
`priorInvoices` one BG-3 each. A paid deposit invoice takes BT-9 from its collection date and, under the
VAT-on-debits option, BT-8 = 72 (the VAT of a deposit is due on collection).

VAT category (BT-118) is chosen from `vatSnapshot.regime`:
NORMAL -> S, FRANCHISE -> E, INTRACOM -> AE. For the two zero-rate regimes the
single tax group has rate 0, basis = `htTotal` (verbatim) and tax `"0.00"`, with
the legal mention as exemption reason (BT-120). A FRANCHISE seller has no VAT
number: BR-E-02 is satisfied by its SIREN as BT-32 (tax registration, scheme FC).

The tree is built with lxml (text nodes are escaped by the serializer, never
concatenated into markup — T-3-10). `parse_cii` is the only parser and it is
hardened against entity expansion and network access.
"""

from __future__ import annotations

from lxml import etree

from app.models import BuyerParty, InvoicePayload, Line, SellerParty

NS_RSM = "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
NS_RAM = "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
NS_UDT = "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100"
NS_QDT = "urn:un:unece:uncefact:data:standard:QualifiedDataType:100"
_NSMAP = {"rsm": NS_RSM, "ram": NS_RAM, "udt": NS_UDT}
# `qdt` is declared on the BG-3 date element only: a document without BG-3 keeps its previous bytes.
_QDT_NSMAP = {"qdt": NS_QDT}

GUIDELINE_EN16931 = "urn:cen.eu:en16931:2017"
SIREN_SCHEME = "0002"  # ISO 6523 ICD: SIRENE, SIREN (9 digits) only (BR-FR-10)
SIRET_SCHEME = "0009"  # ISO 6523 ICD: SIRET (14 digits), BT-29 / BT-46
ROUTING_SCHEME = "0225"  # electronic address scheme: routing address, BT-34 / BT-49
DUE_DATE_TYPE_DEBITS = "5"  # BT-8: VAT due on payment received (debits)
DUE_DATE_TYPE_PAID = "72"  # BT-8: VAT of a paid deposit invoice, due on collection even under the debits option
FRAMEWORK_PREFIX_BY_CATEGORY = {"GOODS": "B", "SERVICES": "S", "MIXED": "M"}  # BT-23, first character
FRAMEWORK_SUFFIX_BY_ROLE = {  # BT-23, second character: 1 standard, 2 deposit, 4 final invoice after deposit
    "STANDARD": "1",
    "DEPOSIT_PAID": "2",
    "DEPOSIT_CREDIT_NOTE": "1",
    "FINAL_AFTER_DEPOSIT": "4",
}
PAYMENT_NOTES = (
    ("AAB", "Pas d'escompte pour paiement anticipé."),
    ("PMD", "En cas de retard de paiement, pénalités au taux de trois fois le taux d'intérêt légal."),
    ("PMT", "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €."),
)
TAX_REGISTRATION_SCHEME = "FC"  # BT-32 seller tax registration identifier (fiscal number)
DATE_FORMAT_102 = "102"  # CCYYMMDD
UNIT_CODE_DEFAULT = "C62"  # UN/ECE Rec 20: "one" (unit)

TYPE_CODE_BY_ROLE = {  # BT-3, keyed by (docType, billingRole)
    ("INVOICE", "STANDARD"): "380",
    ("INVOICE", "DEPOSIT_PAID"): "386",
    ("INVOICE", "FINAL_AFTER_DEPOSIT"): "380",
    ("CREDIT_NOTE", "STANDARD"): "381",
    ("CREDIT_NOTE", "FINAL_AFTER_DEPOSIT"): "381",
    ("CREDIT_NOTE", "DEPOSIT_CREDIT_NOTE"): "503",
}
CATEGORY_BY_REGIME = {"NORMAL": "S", "FRANCHISE": "E", "INTRACOM": "AE"}
ZERO_RATE = "0"
ZERO_AMOUNT = "0.00"

# Never expand entities, never touch the network, never load a DTD (T-3-10, XXE).
_SAFE_PARSER = etree.XMLParser(
    resolve_entities=False,
    no_network=True,
    load_dtd=False,
    dtd_validation=False,
    huge_tree=False,
)


def parse_cii(xml: bytes) -> etree._Element:
    """Parse CII bytes with the hardened parser and return the root element."""
    return etree.fromstring(xml, _SAFE_PARSER)


def _qn(prefixed: str) -> str:
    prefix, local = prefixed.split(":")
    return f"{{{(_NSMAP | _QDT_NSMAP)[prefix]}}}{local}"


def _add(
    parent: etree._Element,
    tag: str,
    text: str | None = None,
    **attrs: str,
) -> etree._Element:
    """Append `<tag>` to `parent`; `text` is set as a text node (escaped on output)."""
    element = etree.SubElement(parent, _qn(tag))
    if text is not None:
        element.text = text
    for name, value in attrs.items():
        element.set(name, value)
    return element


def _rate(value: float) -> str:
    """Format a VAT rate percentage for XML: 20.0 -> "20", 5.5 -> "5.5"."""
    return f"{value:g}"


def _date(parent: etree._Element, tag: str, yyyymmdd: str) -> None:
    holder = _add(parent, tag)
    _add(holder, "udt:DateTimeString", yyyymmdd, format=DATE_FORMAT_102)


def _postal_address(
    party: etree._Element,
    *,
    street: str | None,
    postal_code: str | None,
    city: str | None,
    country: str,
) -> None:
    address = _add(party, "ram:PostalTradeAddress")
    if postal_code:
        _add(address, "ram:PostcodeCode", postal_code)
    if street:
        _add(address, "ram:LineOne", street)
    if city:
        _add(address, "ram:CityName", city)
    _add(address, "ram:CountryID", country)


def _routing(party: etree._Element, routing_address: str | None) -> None:
    """BT-34 / BT-49: URIUniversalCommunication/URIID, right after the postal address."""
    if routing_address:
        uri = _add(party, "ram:URIUniversalCommunication")
        _add(uri, "ram:URIID", routing_address, schemeID=ROUTING_SCHEME)


def _seller_party(parent: etree._Element, seller: SellerParty, regime: str) -> None:
    party = _add(parent, "ram:SellerTradeParty")
    if seller.siret:  # BT-29
        _add(party, "ram:GlobalID", seller.siret, schemeID=SIRET_SCHEME)
    _add(party, "ram:Name", seller.name)
    if seller.siren:  # BT-30
        legal = _add(party, "ram:SpecifiedLegalOrganization")
        _add(legal, "ram:ID", seller.siren, schemeID=SIREN_SCHEME)
    _postal_address(
        party,
        street=seller.legalStreet,
        postal_code=seller.legalPostalCode,
        city=seller.legalCity,
        country=seller.legalCountry,
    )
    _routing(party, seller.routingAddress)
    if seller.vatNumber:  # BT-31
        registration = _add(party, "ram:SpecifiedTaxRegistration")
        _add(registration, "ram:ID", seller.vatNumber, schemeID="VA")
    elif regime == "FRANCHISE" and seller.siren:
        # BR-E-02: an "Exempt" (E) invoice needs a seller VAT id OR tax registration id (BT-32).
        # A franchise-en-base seller has no VAT number, so its SIREN doubles as BT-32 (scheme FC).
        registration = _add(party, "ram:SpecifiedTaxRegistration")
        _add(registration, "ram:ID", seller.siren, schemeID=TAX_REGISTRATION_SCHEME)


def _buyer_party(parent: etree._Element, buyer: BuyerParty) -> None:
    party = _add(parent, "ram:BuyerTradeParty")
    if buyer.siret:  # BT-46
        _add(party, "ram:GlobalID", buyer.siret, schemeID=SIRET_SCHEME)
    _add(party, "ram:Name", buyer.name)
    if buyer.siren:  # BT-47
        legal = _add(party, "ram:SpecifiedLegalOrganization")
        _add(legal, "ram:ID", buyer.siren, schemeID=SIREN_SCHEME)
    _postal_address(
        party,
        street=buyer.street,
        postal_code=buyer.postalCode,
        city=buyer.city,
        country=buyer.country,
    )
    _routing(party, buyer.routingAddress)


def _line_item(parent: etree._Element, position: int, line: Line, regime: str) -> None:
    item = _add(parent, "ram:IncludedSupplyChainTradeLineItem")
    _add(_add(item, "ram:AssociatedDocumentLineDocument"), "ram:LineID", str(position))
    _add(_add(item, "ram:SpecifiedTradeProduct"), "ram:Name", line.description)
    price = _add(_add(item, "ram:SpecifiedLineTradeAgreement"), "ram:NetPriceProductTradePrice")
    _add(price, "ram:ChargeAmount", line.unitPrice)
    delivery = _add(item, "ram:SpecifiedLineTradeDelivery")
    _add(delivery, "ram:BilledQuantity", line.quantity, unitCode=UNIT_CODE_DEFAULT)
    settlement = _add(item, "ram:SpecifiedLineTradeSettlement")
    tax = _add(settlement, "ram:ApplicableTradeTax")
    _add(tax, "ram:TypeCode", "VAT")
    _add(tax, "ram:CategoryCode", CATEGORY_BY_REGIME[regime])
    # Exempt and reverse-charge lines carry rate 0 whatever rate the stored line had.
    _add(tax, "ram:RateApplicablePercent", _rate(line.vatRate) if regime == "NORMAL" else ZERO_RATE)
    summation = _add(settlement, "ram:SpecifiedTradeSettlementLineMonetarySummation")
    _add(summation, "ram:LineTotalAmount", line.lineTotal)


def _tax_group(
    parent: etree._Element,
    *,
    category: str,
    rate: str,
    base: str,
    amount: str,
    exemption_reason: str | None,
    due_date_type: str | None,
) -> None:
    """One BG-23 breakdown. Child order follows the CII XSD sequence."""
    tax = _add(parent, "ram:ApplicableTradeTax")
    _add(tax, "ram:CalculatedAmount", amount)  # BT-117
    _add(tax, "ram:TypeCode", "VAT")
    if exemption_reason:
        _add(tax, "ram:ExemptionReason", exemption_reason)  # BT-120
    _add(tax, "ram:BasisAmount", base)  # BT-116
    _add(tax, "ram:CategoryCode", category)  # BT-118
    if due_date_type:
        _add(tax, "ram:DueDateTypeCode", due_date_type)  # BT-8
    _add(tax, "ram:RateApplicablePercent", rate)  # BT-119


def _tax_groups(settlement: etree._Element, payload: InvoicePayload) -> None:
    snapshot = payload.vatSnapshot
    category = CATEGORY_BY_REGIME[snapshot.regime]
    # The applicability rule (D-09) lives in the TS `isVatOnDebitsApplicable`; copy its verdict.
    due_date_type = DUE_DATE_TYPE_DEBITS if payload.vatOnDebitsApplies else None
    if payload.billingRole == "DEPOSIT_PAID" and due_date_type:
        due_date_type = DUE_DATE_TYPE_PAID
    if snapshot.regime == "NORMAL":
        for group in snapshot.tva:
            _tax_group(
                settlement,
                category=category,
                rate=_rate(group.rate),
                base=group.base,
                amount=group.amount,
                exemption_reason=None,
                due_date_type=due_date_type,
            )
        return
    _tax_group(
        settlement,
        category=category,
        rate=ZERO_RATE,
        base=payload.htTotal,
        amount=ZERO_AMOUNT,
        exemption_reason=snapshot.legalMention,
        due_date_type=due_date_type,
    )


def build_cii_xml(payload: InvoicePayload) -> bytes:
    """Build the EN16931 CII document for `payload` and return UTF-8 XML bytes.

    Every monetary element is a verbatim copy of a payload string.
    Raises `ValueError` when the payload cannot yield a valid EN16931 document
    (no buyer: BR-07 makes BG-7 mandatory).
    """
    if payload.buyer is None:
        raise ValueError("buyer is required to build an EN16931 invoice (BR-07)")

    root = etree.Element(_qn("rsm:CrossIndustryInvoice"), nsmap=_NSMAP)

    context = _add(root, "rsm:ExchangedDocumentContext")
    if payload.operationCategory:  # BT-23, must precede the guideline in the XSD sequence
        framework = _add(context, "ram:BusinessProcessSpecifiedDocumentContextParameter")
        frame = FRAMEWORK_PREFIX_BY_CATEGORY[payload.operationCategory] + FRAMEWORK_SUFFIX_BY_ROLE[payload.billingRole]
        _add(framework, "ram:ID", frame)
    guideline = _add(context, "ram:GuidelineSpecifiedDocumentContextParameter")
    _add(guideline, "ram:ID", GUIDELINE_EN16931)

    document = _add(root, "rsm:ExchangedDocument")
    _add(document, "ram:ID", payload.invoiceNumber)  # BT-1
    _add(document, "ram:TypeCode", TYPE_CODE_BY_ROLE[(payload.docType, payload.billingRole)])  # BT-3
    _date(document, "ram:IssueDateTime", payload.issuedAt)  # BT-2
    for subject_code, content in PAYMENT_NOTES:
        note = _add(document, "ram:IncludedNote")
        _add(note, "ram:Content", content)
        _add(note, "ram:SubjectCode", subject_code)

    transaction = _add(root, "rsm:SupplyChainTradeTransaction")
    for position, line in enumerate(payload.lines, start=1):
        _line_item(transaction, position, line, payload.vatSnapshot.regime)

    agreement = _add(transaction, "ram:ApplicableHeaderTradeAgreement")
    # Chorus Pro references (D-15), assumption A3: the whole mapping is these two spots; swap here if the
    # accountant or Chorus Pro says otherwise. BT-10 is the first child of the agreement.
    if payload.buyerReference:
        _add(agreement, "ram:BuyerReference", payload.buyerReference)  # BT-10
    _seller_party(agreement, payload.seller, payload.vatSnapshot.regime)
    _buyer_party(agreement, payload.buyer)
    if payload.orderReference:  # BT-13, right after BuyerTradeParty in the XSD sequence
        order = _add(agreement, "ram:BuyerOrderReferencedDocument")
        _add(order, "ram:IssuerAssignedID", payload.orderReference)

    # Mandatory in the CII sequence yet forbidden empty (schematron R008): fill with
    # the delivery date (BT-72 = issue date for a service invoice).
    delivery = _add(transaction, "ram:ApplicableHeaderTradeDelivery")
    if payload.deliveryAddress:  # BG-15
        ship_to = _add(delivery, "ram:ShipToTradeParty")
        _postal_address(
            ship_to,
            street=payload.deliveryAddress.street,
            postal_code=payload.deliveryAddress.postalCode,
            city=payload.deliveryAddress.city,
            country=payload.deliveryAddress.country,
        )
    event = _add(delivery, "ram:ActualDeliverySupplyChainEvent")
    _date(event, "ram:OccurrenceDateTime", payload.issuedAt)

    settlement = _add(transaction, "ram:ApplicableHeaderTradeSettlement")
    _add(settlement, "ram:InvoiceCurrencyCode", payload.currency)  # BT-5
    _tax_groups(settlement, payload)
    # BT-9: a paid deposit invoice shows its collection date, which may precede BT-2.
    paid_deposit = payload.deposit if payload.billingRole == "DEPOSIT_PAID" else None
    due_date = paid_deposit.collectedAt if paid_deposit else payload.dueDate
    if due_date:
        terms = _add(settlement, "ram:SpecifiedTradePaymentTerms")
        _date(terms, "ram:DueDateDateTime", due_date)  # BT-9

    summation = _add(settlement, "ram:SpecifiedTradeSettlementHeaderMonetarySummation")
    _add(summation, "ram:LineTotalAmount", payload.htTotal)  # BT-106
    _add(summation, "ram:TaxBasisTotalAmount", payload.htTotal)  # BT-109
    _add(summation, "ram:TaxTotalAmount", payload.vatTotal, currencyID=payload.currency)  # BT-110
    _add(summation, "ram:GrandTotalAmount", payload.ttcTotal)  # BT-112
    if payload.paidAmount:  # BT-113, paid deposit invoice only
        _add(summation, "ram:TotalPrepaidAmount", payload.paidAmount)
    _add(summation, "ram:DuePayableAmount", payload.duePayableAmount or payload.ttcTotal)  # BT-115
    for prior in payload.priorInvoices:  # BG-3, right after the summation in the XSD sequence
        reference = _add(settlement, "ram:InvoiceReferencedDocument")
        _add(reference, "ram:IssuerAssignedID", prior.number)  # BT-25
        issued = _add(reference, "ram:FormattedIssueDateTime")
        element = etree.SubElement(issued, _qn("qdt:DateTimeString"), nsmap=_QDT_NSMAP)  # BT-26
        element.text = prior.issuedAt
        element.set("format", DATE_FORMAT_102)

    xml = etree.tostring(root, xml_declaration=True, encoding="UTF-8")
    parse_cii(xml)  # round-trip through the hardened parser: output must be well-formed
    return xml
