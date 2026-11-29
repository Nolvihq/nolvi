"""Pydantic v2 boundary contract for the NestJS -> Factur-X payload (T-3-12).

Mirrors `InvoiceDto` + `OrgIdentity`/`ClientIdentity` snapshots + `VatTotals`
(with the per-rate `base`, BT-116) from `packages/shared` / `packages/invoicing`.
Phase 2 adds the reform fields: SIRET and routing address per party (BT-29/34, BT-46/49),
`operationCategory` (BT-23), `deliveryAddress` (BG-15) and `vatOnDebitsApplies` (BT-8, computed
by the TS side via `isVatOnDebitsApplicable`; never recomputed here).
Phase 3 adds the deposit-invoice fields: `billingRole` (decides BT-3 and the BT-23 suffix), `priorInvoices` (BG-3),
`paidAmount` (BT-113), `duePayableAmount` (BT-115) and `deposit` (PDF facts). All are decided by the TS side;
this module only checks their consistency by string comparison.
Attribute names stay camelCase on purpose: they ARE the JSON contract.

Money discipline (FX-02): every monetary value is a `str` validated by regex,
never a binary-fraction number type. This module only checks shape and light
consistency (string equality); it performs no monetary arithmetic. The only
non-string numeric fields are VAT *rates* (percentages, not money).
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

# XML 1.0 forbids these code points; lxml refuses them, so reject at the boundary (422, not 500).
_XML_INVALID_CHARS = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]")
_COMPACT_DATE = re.compile(r"^\d{8}$")

# Two-decimal money string, optionally negative (credit notes): "100.00", "-50.00".
Money = Annotated[str, StringConstraints(strict=True, pattern=r"^-?\d+\.\d{2}$")]
# Unit price / quantity keep the stored precision (Decimal column, any scale).
DecimalString = Annotated[str, StringConstraints(strict=True, pattern=r"^-?\d+(\.\d+)?$")]
CountryCode = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Z]{2}$")]
# BR-FR-10: BT-30 / BT-47 (scheme 0002) is a SIREN, exactly 9 digits. The SIRET (14 digits) goes to BT-29 / BT-46.
Siren = Annotated[str, StringConstraints(strict=True, pattern=r"^\d{9}$")]
Siret = Annotated[str, StringConstraints(strict=True, pattern=r"^\d{14}$")]
# BR-FR-23/25: routing address (BT-34 / BT-49), SIREN-prefixed, no ISO 6523 prefix.
RoutingAddress = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Za-z0-9._-]{1,125}$")]
Rate = Annotated[float, Field(ge=0, le=100)]  # percentage, never money
# BR-FR-01/02: BT-1 / BT-25 are at most 35 characters from this alphabet (no space).
InvoiceReference = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Za-z0-9+\-_/]{1,35}$")]
BillingRole = Literal["STANDARD", "DEPOSIT_PAID", "FINAL_AFTER_DEPOSIT", "DEPOSIT_CREDIT_NOTE"]
ZERO_MONEY = "0.00"
# (docType, billingRole) pairs the CII builder knows how to express (BT-3 and BT-23 tables in `cii.py`).
VALID_ROLES_BY_DOC_TYPE = {
    "INVOICE": {"STANDARD", "DEPOSIT_PAID", "FINAL_AFTER_DEPOSIT"},
    "CREDIT_NOTE": {"STANDARD", "FINAL_AFTER_DEPOSIT", "DEPOSIT_CREDIT_NOTE"},
}


def _check_xml_text(value: str) -> str:
    if _XML_INVALID_CHARS.search(value):
        raise ValueError("contains characters that are invalid in XML 1.0")
    return value


XmlText = Annotated[str, StringConstraints(strict=True, min_length=1, max_length=2000)]

_FROZEN = ConfigDict(frozen=True, extra="ignore")


def _to_compact_date(value: object) -> object:
    """Normalise an ISO date/datetime (or YYYYMMDD) to the CII format 102 (YYYYMMDD)."""
    if not isinstance(value, str):
        return value
    if _COMPACT_DATE.match(value):
        datetime.strptime(value, "%Y%m%d")  # raises ValueError on 20261345
        return value
    # The date part is used as sent: NestJS owns the timezone decision.
    parsed = datetime.fromisoformat(value) if "T" in value else date.fromisoformat(value)
    return parsed.strftime("%Y%m%d")


def _check_party_identifiers(siren: str | None, siret: str | None, routing: str | None) -> None:
    """BR-FR-21/22: SIRET starts with the SIREN; the routing address starts with the SIREN."""
    if siret and siren and siret[:9] != siren:
        raise ValueError("siret must start with the siren")
    if routing and not (siren and routing.startswith(siren)):
        raise ValueError("routingAddress must start with the party siren")


class SellerParty(BaseModel):
    """Frozen seller identity (`OrgIdentity`)."""

    model_config = _FROZEN

    name: XmlText
    vatNumber: XmlText | None = None
    siren: Siren | None = None
    siret: Siret | None = None
    routingAddress: RoutingAddress | None = None
    country: CountryCode
    legalStreet: XmlText | None = None
    legalPostalCode: XmlText | None = None
    legalCity: XmlText | None = None
    legalCountry: CountryCode

    @model_validator(mode="after")
    def _has_legal_identifier(self) -> SellerParty:
        # BR-CO-26: the seller must carry at least one legal identifier (BT-30 or BT-31).
        if not self.siren and not self.vatNumber:
            raise ValueError("seller needs a SIREN or a VAT number (BR-CO-26)")
        _check_party_identifiers(self.siren, self.siret, self.routingAddress)
        return self

    @field_validator("name", "vatNumber", "legalStreet", "legalPostalCode", "legalCity")
    @classmethod
    def _xml_safe(cls, value: str | None) -> str | None:
        return None if value is None else _check_xml_text(value)


class BuyerParty(BaseModel):
    """Frozen buyer identity (`ClientIdentity`)."""

    model_config = _FROZEN

    name: XmlText
    siren: Siren | None = None
    siret: Siret | None = None
    routingAddress: RoutingAddress | None = None
    country: CountryCode
    street: XmlText | None = None
    postalCode: XmlText | None = None
    city: XmlText | None = None

    @model_validator(mode="after")
    def _consistent_identifiers(self) -> BuyerParty:
        _check_party_identifiers(self.siren, self.siret, self.routingAddress)
        return self

    @field_validator("name", "street", "postalCode", "city")
    @classmethod
    def _xml_safe(cls, value: str | None) -> str | None:
        return None if value is None else _check_xml_text(value)


class DeliveryAddress(BaseModel):
    """Delivery address (BG-15). `country` is mandatory (BR-57)."""

    model_config = _FROZEN

    street: XmlText
    postalCode: XmlText
    city: XmlText
    country: CountryCode

    @field_validator("street", "postalCode", "city")
    @classmethod
    def _xml_safe(cls, value: str) -> str:
        return _check_xml_text(value)


class Line(BaseModel):
    """Invoice line (BG-25). `lineTotal` is precomputed by NestJS, never derived here."""

    model_config = _FROZEN

    description: XmlText
    quantity: DecimalString
    unitPrice: DecimalString
    vatRate: Rate  # percentage (20 = 20 %), same unit as `VatGroup.rate`
    lineTotal: Money

    @field_validator("description")
    @classmethod
    def _xml_safe(cls, value: str) -> str:
        return _check_xml_text(value)


class VatGroup(BaseModel):
    """One VAT breakdown group (BG-23): rate BT-119, tax BT-117, basis BT-116."""

    model_config = _FROZEN

    rate: Rate
    amount: Money
    base: Money


class VatSnapshot(BaseModel):
    """`VatTotals` frozen at issuance."""

    model_config = _FROZEN

    ht: Money
    ttc: Money
    regime: Literal["NORMAL", "FRANCHISE", "INTRACOM"]
    legalMention: XmlText | None = None
    tva: list[VatGroup]

    @field_validator("legalMention")
    @classmethod
    def _xml_safe(cls, value: str | None) -> str | None:
        return None if value is None else _check_xml_text(value)

    @model_validator(mode="after")
    def _groups_match_regime(self) -> VatSnapshot:
        if self.regime == "NORMAL" and not self.tva:
            raise ValueError("NORMAL regime needs at least one VAT group (BR-CO-18)")
        if self.regime != "NORMAL" and self.tva:
            raise ValueError(f"{self.regime} regime must not carry VAT groups")
        if self.regime != "NORMAL" and not self.legalMention:
            raise ValueError(f"{self.regime} regime needs its legal mention (BT-120)")
        return self


class PriorInvoiceRef(BaseModel):
    """BG-3: a preceding invoice (a numbered deposit invoice, or the document a credit note cancels)."""

    model_config = _FROZEN

    number: InvoiceReference  # BT-25
    issuedAt: str  # BT-26, normalised to YYYYMMDD

    @field_validator("issuedAt", mode="before")
    @classmethod
    def _normalise_date(cls, value: object) -> object:
        return _to_compact_date(value)

    @field_validator("number")
    @classmethod
    def _xml_safe(cls, value: str) -> str:
        return _check_xml_text(value)


class DepositFacts(BaseModel):
    """What the PDF of a paid deposit invoice shows; none of it reaches the XML except the collection date."""

    model_config = _FROZEN

    collectedAt: str  # BT-9 of the XML, normalised to YYYYMMDD
    collectedAmount: Money
    gapAmount: Money  # absolute value, "0.00" when the invoice total equals the collected amount

    @field_validator("collectedAt", mode="before")
    @classmethod
    def _normalise_date(cls, value: object) -> object:
        return _to_compact_date(value)


class InvoicePayload(BaseModel):
    """Full payload of `POST /facturx/generate`."""

    model_config = _FROZEN

    # Visible-text language of the PDF only (D-23): frozen at issuance by the TS side, never read by the XML builder.
    locale: Literal["fr", "en"] = "fr"
    invoiceNumber: XmlText  # BT-1
    issuedAt: str  # BT-2, normalised to YYYYMMDD (format 102)
    docType: Literal["INVOICE", "CREDIT_NOTE"]  # BT-3 (380 / 381)
    currency: Literal["EUR"]  # BT-5
    dueDate: str | None = None  # BT-9, normalised to YYYYMMDD
    seller: SellerParty
    buyer: BuyerParty | None = None
    lines: Annotated[list[Line], Field(min_length=1)]
    vatSnapshot: VatSnapshot
    htTotal: Money
    vatTotal: Money
    ttcTotal: Money
    operationCategory: Literal["GOODS", "SERVICES", "MIXED"] | None = None  # BT-23 (None = pre-phase invoice)
    deliveryAddress: DeliveryAddress | None = None  # BG-15
    # BT-8 = 5. Computed by the TS side (isVatOnDebitsApplicable, D-09); Python never recomputes it.
    vatOnDebitsApplies: bool = False
    billingRole: BillingRole = "STANDARD"  # BT-3 (386 / 503) and BT-23 suffix (2 / 4), decided by the TS side
    priorInvoices: list[PriorInvoiceRef] = []  # BG-3
    paidAmount: Money | None = None  # BT-113, deposit invoice only (= ttcTotal)
    duePayableAmount: Money | None = None  # BT-115, defaults to ttcTotal
    deposit: DepositFacts | None = None
    # Chorus Pro references (D-15, assumption A3): service code -> BT-10, commitment number -> BT-13.
    buyerReference: XmlText | None = None
    orderReference: XmlText | None = None

    @field_validator("issuedAt", "dueDate", mode="before")
    @classmethod
    def _normalise_date(cls, value: object) -> object:
        return _to_compact_date(value)

    @field_validator("invoiceNumber")
    @classmethod
    def _xml_safe(cls, value: str) -> str:
        return _check_xml_text(value)

    @field_validator("buyerReference", "orderReference")
    @classmethod
    def _references_xml_safe(cls, value: str | None) -> str | None:
        return None if value is None else _check_xml_text(value)

    @model_validator(mode="after")
    def _totals_match_snapshot(self) -> InvoicePayload:
        # NestJS sets htTotal/ttcTotal from the snapshot; a mismatch means a caller bug.
        if self.htTotal != self.vatSnapshot.ht or self.ttcTotal != self.vatSnapshot.ttc:
            raise ValueError("htTotal/ttcTotal must equal vatSnapshot.ht/ttc")
        return self

    @model_validator(mode="after")
    def _role_is_consistent(self) -> InvoicePayload:
        if self.billingRole not in VALID_ROLES_BY_DOC_TYPE[self.docType]:
            raise ValueError(f"billingRole {self.billingRole} is not valid for a {self.docType}")
        if self.billingRole != "STANDARD" and self.operationCategory is None:
            raise ValueError("a deposit-related document needs an operationCategory (BT-23)")
        if self.billingRole == "DEPOSIT_PAID":
            if self.paidAmount != self.ttcTotal:
                raise ValueError("a paid deposit invoice needs paidAmount equal to ttcTotal (BR-FR-CO-09)")
            if self.duePayableAmount != ZERO_MONEY:
                raise ValueError("a paid deposit invoice must have a duePayableAmount of 0.00")
            if self.deposit is None:
                raise ValueError("a paid deposit invoice needs its deposit facts")
        elif self.paidAmount is not None:
            raise ValueError("paidAmount is only valid on a paid deposit invoice")
        return self
