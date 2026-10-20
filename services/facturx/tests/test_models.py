"""Boundary validation of the NestJS payload (InvoicePayload, T-3-12)."""

from __future__ import annotations

import copy
from typing import Any

import pytest
from pydantic import ValidationError

from app.models import InvoicePayload


def test_payload_model_accepts_every_regime_fixture(regime_payload: dict[str, Any]) -> None:
    parsed = InvoicePayload(**regime_payload)
    assert parsed.invoiceNumber == regime_payload["invoiceNumber"]
    assert parsed.htTotal == regime_payload["htTotal"]


def test_payload_model_keeps_money_as_strings(regime_payload: dict[str, Any]) -> None:
    parsed = InvoicePayload(**regime_payload)
    for value in (parsed.htTotal, parsed.vatTotal, parsed.ttcTotal, parsed.vatSnapshot.ht):
        assert isinstance(value, str)
    for group in parsed.vatSnapshot.tva:
        assert isinstance(group.amount, str)
        assert isinstance(group.base, str)
    for line in parsed.lines:
        assert isinstance(line.lineTotal, str)
        assert isinstance(line.unitPrice, str)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2026-07-05T09:30:00.000Z", "20260705"),
        ("2026-07-05", "20260705"),
        ("20260705", "20260705"),
    ],
)
def test_payload_model_normalises_dates_to_102(raw: str, expected: str, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["issuedAt"] = raw
    assert InvoicePayload(**payload).issuedAt == expected


def test_payload_model_due_date_optional(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["dueDate"] = None
    assert InvoicePayload(**payload).dueDate is None


def test_payload_model_rejects_unparseable_date(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["issuedAt"] = "not-a-date"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


@pytest.mark.parametrize("field", ["htTotal", "vatTotal", "ttcTotal"])
@pytest.mark.parametrize("bad", ["100", "100.5", "1e2", "abc", "100.000", "", " 100.00"])
def test_payload_model_rejects_malformed_money(field: str, bad: str, make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload[field] = bad
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_float_money(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["htTotal"] = 99.95
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_malformed_group_amounts(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["vatSnapshot"]["tva"][0]["base"] = "99.9"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_negative_amounts_allowed_for_credit_notes(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["docType"] = "CREDIT_NOTE"
    payload["htTotal"] = "-99.95"
    payload["vatSnapshot"]["ht"] = "-99.95"
    assert InvoicePayload(**payload).htTotal == "-99.95"


def test_payload_model_exempt_regime_needs_legal_mention(make_payload: Any) -> None:
    payload = make_payload("intracom")
    payload["vatSnapshot"]["legalMention"] = None
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_totals_diverging_from_snapshot(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["htTotal"] = "100.00"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_normal_regime_needs_vat_groups(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["vatSnapshot"]["tva"] = []
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_franchise_rejects_vat_groups(make_payload: Any) -> None:
    payload = make_payload("franchise")
    payload["vatSnapshot"]["tva"] = [{"rate": 20, "amount": "0.00", "base": "100.00"}]
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_requires_seller_country(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    del payload["seller"]["country"]
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_requires_non_empty_legal_country(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["seller"]["legalCountry"] = ""
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_requires_buyer_country(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["buyer"]["country"] = ""
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_seller_needs_siren_or_vat(make_payload: Any) -> None:
    """BR-CO-26: at least one seller legal identifier."""
    payload = make_payload("franchise")
    payload["seller"]["siren"] = None
    payload["seller"]["vatNumber"] = None
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_buyer_may_be_absent(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["buyer"] = None
    assert InvoicePayload(**payload).buyer is None


def test_payload_model_requires_lines(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["lines"] = []
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_unknown_regime(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["vatSnapshot"]["regime"] = "WHATEVER"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_unknown_doc_type(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["docType"] = "QUOTE"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_rejects_xml_control_chars_in_free_text(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    payload["lines"][0]["description"] = "bad\x00text"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_payload_model_keeps_markup_like_text_untouched(make_payload: Any) -> None:
    """Escaping is the serializer's job; the boundary must not mangle text."""
    payload = make_payload("normal_mono")
    payload["lines"][0]["description"] = "R&D <phase 1> \"A\""
    parsed = InvoicePayload(**payload)
    assert parsed.lines[0].description == "R&D <phase 1> \"A\""


def test_payload_model_does_not_mutate_input(make_payload: Any) -> None:
    payload = make_payload("normal_multi")
    snapshot = copy.deepcopy(payload)
    InvoicePayload(**payload)
    assert payload == snapshot


# --- Phase 2: reform fields (identity, routing, operation category, delivery) ---


def test_siren_rejects_fourteen_digits(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["seller"]["siren"] = "91234567800003"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_siret_rejects_wrong_length(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["seller"]["siret"] = "123"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_routing_address_rejects_iso6523_prefix(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["seller"]["routingAddress"] = "iso6523-actorid-upis::0225:912345678"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_routing_address_must_start_with_party_siren(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["seller"]["routingAddress"] = "852147963_X"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_siret_must_start_with_siren(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["seller"]["siret"] = "85214796300003"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_buyer_siret_must_start_with_siren(make_payload: Any) -> None:
    payload = make_payload("client_public")
    payload["buyer"]["siret"] = "91234567800003"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_operation_category_rejects_unknown_value(make_payload: Any) -> None:
    payload = make_payload("services")
    payload["operationCategory"] = "OTHER"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_delivery_address_requires_country(make_payload: Any) -> None:
    payload = make_payload("biens_livraison")
    del payload["deliveryAddress"]["country"]
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_delivery_address_rejects_xml_invalid_characters(make_payload: Any) -> None:
    payload = make_payload("biens_livraison")
    payload["deliveryAddress"]["street"] = "3 rue\x01 du Dépôt"
    with pytest.raises(ValidationError):
        InvoicePayload(**payload)


def test_vat_on_debits_applies_defaults_to_false(make_payload: Any) -> None:
    payload = make_payload("normal_mono")
    del payload["vatOnDebitsApplies"]
    assert InvoicePayload(**payload).vatOnDebitsApplies is False
