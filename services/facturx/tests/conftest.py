"""Shared pytest fixtures for the Factur-X microservice.

Four regime payloads mirror what the NestJS side sends (InvoiceDto snapshots +
`computeVatTotals` output incl. the per-rate `base`, BT-116). Every monetary
value is a string precomputed the way decimal.js does (ROUND_HALF_UP on each
rate group sum) — the Python service never recomputes them, tests included:
the numbers below are hard-coded literals.

Fixtures: NORMAL mono-rate, NORMAL multi-rate, FRANCHISE, INTRACOM.
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

REGIME_FIXTURE_IDS = ("normal_mono", "normal_multi", "franchise", "intracom")

_FRANCHISE_MENTION = "Article 293B du CGI — TVA non applicable"
_INTRACOM_MENTION = "Autoliquidation — TVA due par le preneur"


def _seller(*, vat_number: str | None) -> dict[str, Any]:
    return {
        "name": "Kessel SAS",
        "vatNumber": vat_number,
        "siren": "912345678",
        "country": "FR",
        "legalStreet": "10 Rue de la Paix",
        "legalPostalCode": "75002",
        "legalCity": "Paris",
        "legalCountry": "FR",
    }


def _buyer(*, country: str = "FR") -> dict[str, Any]:
    return {
        "name": "Client Exemple SARL",
        "siren": "852147963",
        "country": country,
        "street": "5 Avenue des Champs",
        "postalCode": "69001",
        "city": "Lyon",
    }


def _payload(
    *,
    invoice_number: str,
    seller: dict[str, Any],
    buyer: dict[str, Any],
    lines: list[dict[str, Any]],
    ht: str,
    vat: str,
    ttc: str,
    regime: str,
    tva: list[dict[str, Any]],
    legal_mention: str | None,
) -> dict[str, Any]:
    return {
        "invoiceNumber": invoice_number,
        "issuedAt": "2026-07-05T09:30:00.000Z",
        "docType": "INVOICE",
        "currency": "EUR",
        "dueDate": "2026-08-04T00:00:00.000Z",
        "seller": seller,
        "buyer": buyer,
        "lines": lines,
        "vatSnapshot": {
            "ht": ht,
            "ttc": ttc,
            "regime": regime,
            "legalMention": legal_mention,
            "tva": tva,
        },
        "htTotal": ht,
        "vatTotal": vat,
        "ttcTotal": ttc,
    }


def _payload_normal_mono() -> dict[str, Any]:
    # 5 x 19.99 = 99.95 HT ; 20% -> 19.99 ; TTC 119.94
    return _payload(
        invoice_number="FA-2026-0001",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Prestation de conseil",
                "quantity": "5",
                "unitPrice": "19.99",
                "vatRate": 20,
                "lineTotal": "99.95",
            }
        ],
        ht="99.95",
        vat="19.99",
        ttc="119.94",
        regime="NORMAL",
        tva=[{"rate": 20, "amount": "19.99", "base": "99.95"}],
        legal_mention=None,
    )


def _payload_normal_multi() -> dict[str, Any]:
    # 100.00 @ 20% (20.00) + 50.00 @ 5.5% (2.75) -> HT 150.00, VAT 22.75, TTC 172.75
    return _payload(
        invoice_number="FA-2026-0002",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Conseil",
                "quantity": "1",
                "unitPrice": "100.00",
                "vatRate": 20,
                "lineTotal": "100.00",
            },
            {
                "description": "Support imprime",
                "quantity": "1",
                "unitPrice": "50.00",
                "vatRate": 5.5,
                "lineTotal": "50.00",
            },
        ],
        ht="150.00",
        vat="22.75",
        ttc="172.75",
        regime="NORMAL",
        tva=[
            {"rate": 5.5, "amount": "2.75", "base": "50.00"},
            {"rate": 20, "amount": "20.00", "base": "100.00"},
        ],
        legal_mention=None,
    )


def _payload_franchise() -> dict[str, Any]:
    # Franchise en base : pas de TVA, tva[] vide, TTC == HT. Pas de numero de TVA vendeur.
    return _payload(
        invoice_number="FA-2026-0003",
        seller=_seller(vat_number=None),
        buyer=_buyer(),
        lines=[
            {
                "description": "Prestation de conseil",
                "quantity": "2",
                "unitPrice": "50.00",
                "vatRate": 20,
                "lineTotal": "100.00",
            }
        ],
        ht="100.00",
        vat="0.00",
        ttc="100.00",
        regime="FRANCHISE",
        tva=[],
        legal_mention=_FRANCHISE_MENTION,
    )


def _payload_intracom() -> dict[str, Any]:
    # Autoliquidation : acheteur UE, tva[] vide, TTC == HT.
    return _payload(
        invoice_number="FA-2026-0004",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(country="DE"),
        lines=[
            {
                "description": "Prestation de service B2B",
                "quantity": "1",
                "unitPrice": "100.00",
                "vatRate": 20,
                "lineTotal": "100.00",
            }
        ],
        ht="100.00",
        vat="0.00",
        ttc="100.00",
        regime="INTRACOM",
        tva=[],
        legal_mention=_INTRACOM_MENTION,
    )


_BUILDERS = {
    "normal_mono": _payload_normal_mono,
    "normal_multi": _payload_normal_multi,
    "franchise": _payload_franchise,
    "intracom": _payload_intracom,
}


@pytest.fixture(params=REGIME_FIXTURE_IDS)
def regime_payload(request: pytest.FixtureRequest) -> dict[str, Any]:
    """Each of the four regime payloads in turn (parametrized fixture)."""
    return _BUILDERS[request.param]()


@pytest.fixture
def make_payload() -> Any:
    """Factory: `make_payload("franchise")` returns a fresh deep-copied dict."""

    def _make(name: str) -> dict[str, Any]:
        return copy.deepcopy(_BUILDERS[name]())

    return _make


@pytest.fixture
def sample_payload() -> dict[str, Any]:
    """Default payload (NORMAL mono-rate) used by the PDF conformance spike."""
    return _payload_normal_mono()
