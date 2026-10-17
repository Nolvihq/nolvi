"""Pydantic v2 boundary contract for the NestJS -> Factur-X payload (T-3-12).

Mirrors `InvoiceDto` + `OrgIdentity`/`ClientIdentity` snapshots + `VatTotals`
(with the per-rate `base`, BT-116) from `packages/shared` / `packages/invoicing`.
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
# SIREN (9 digits) or SIRET (14 digits) — both valid under ISO 6523 scheme 0002.
Siren = Annotated[str, StringConstraints(strict=True, pattern=r"^\d{9}(\d{5})?$")]
Rate = Annotated[float, Field(ge=0, le=100)]  # percentage, never money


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


class SellerParty(BaseModel):
    """Frozen seller identity (`OrgIdentity`)."""

    model_config = _FROZEN

    name: XmlText
    vatNumber: XmlText | None = None
    siren: Siren | None = None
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
    country: CountryCode
    street: XmlText | None = None
    postalCode: XmlText | None = None
    city: XmlText | None = None

    @field_validator("name", "street", "postalCode", "city")
    @classmethod
    def _xml_safe(cls, value: str | None) -> str | None:
        return None if value is None else _check_xml_text(value)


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


class InvoicePayload(BaseModel):
    """Full payload of `POST /facturx/generate`."""

    model_config = _FROZEN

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

    @field_validator("issuedAt", "dueDate", mode="before")
    @classmethod
    def _normalise_date(cls, value: object) -> object:
        return _to_compact_date(value)

    @field_validator("invoiceNumber")
    @classmethod
    def _xml_safe(cls, value: str) -> str:
        return _check_xml_text(value)

    @model_validator(mode="after")
    def _totals_match_snapshot(self) -> InvoicePayload:
        # NestJS sets htTotal/ttcTotal from the snapshot; a mismatch means a caller bug.
        if self.htTotal != self.vatSnapshot.ht or self.ttcTotal != self.vatSnapshot.ttc:
            raise ValueError("htTotal/ttcTotal must equal vatSnapshot.ht/ttc")
        return self
