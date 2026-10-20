"""Shared pytest fixtures for the Factur-X microservice.

Five regime payloads mirror what the NestJS side sends (InvoiceDto snapshots +
`computeVatTotals` output incl. the per-rate `base`, BT-116). Every monetary
value is a string precomputed the way decimal.js does (ROUND_HALF_UP on each
rate group sum) — the Python service never recomputes them, tests included:
the numbers below are hard-coded literals.

Fixtures: NORMAL mono-rate, NORMAL multi-rate, NORMAL multi-rate with fractional cents
(CR-01 non-regression), FRANCHISE, INTRACOM, plus three D-11 deposit-deduction invoices
(negative-quantity lines, positive unit price) : mono-rate, multi-rate, net zero.

Phase 2 (reform fields): `services`, `biens_livraison`, `mixte_debits`, `client_public`,
`client_etranger`, `avoir_services` carry SIRET/SIREN, routing addresses, operation category
(BT-23), delivery address (BG-15) and `vatOnDebitsApplies` (BT-8). `contract_reference` is the
payload frozen in `fixtures/contract_payload.json` (TS -> Python contract, replayed by plan 02-05).
"""

from __future__ import annotations

import copy
from typing import Any

import pytest

REGIME_FIXTURE_IDS = (
    "normal_mono",
    "normal_multi",
    "normal_multi_fractional",
    "franchise",
    "intracom",
    "normal_deposit_deduction",
    "normal_multi_deposit_deduction",
    "net_zero",
)
REFORM_FIXTURE_IDS = ("services", "biens_livraison", "mixte_debits", "client_public", "client_etranger")

_FRANCHISE_MENTION = "Article 293B du CGI — TVA non applicable"
_INTRACOM_MENTION = "Autoliquidation — TVA due par le preneur"


def _seller(*, vat_number: str | None) -> dict[str, Any]:
    return {
        "name": "Kessel SAS",
        "vatNumber": vat_number,
        "siren": "912345678",
        "siret": "91234567800003",
        "routingAddress": "912345678",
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
        "siret": None,
        "routingAddress": "852147963",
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
    operation_category: str | None = None,
    delivery_address: dict[str, Any] | None = None,
    vat_on_debits_applies: bool = False,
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
        "operationCategory": operation_category,
        "deliveryAddress": delivery_address,
        "vatOnDebitsApplies": vat_on_debits_applies,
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


def _payload_normal_multi_fractional() -> dict[str, Any]:
    # CR-01 non-regression (D-GAP-02) : 0.25 x 33.33 @ 20% et @ 5.5%. Chaque base exacte vaut 8.3325
    # -> 8.33 ; HT = somme des bases arrondies = 16.66 (D-GAP-01) ; TVA 1.67 + 0.46 = 2.13 ; TTC 18.79.
    return _payload(
        invoice_number="FA-2026-0005",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Conseil (quart d'heure)",
                "quantity": "0.25",
                "unitPrice": "33.33",
                "vatRate": 20,
                "lineTotal": "8.33",
            },
            {
                "description": "Support (quart d'heure)",
                "quantity": "0.25",
                "unitPrice": "33.33",
                "vatRate": 5.5,
                "lineTotal": "8.33",
            },
        ],
        ht="16.66",
        vat="2.13",
        ttc="18.79",
        regime="NORMAL",
        tva=[
            {"rate": 5.5, "amount": "0.46", "base": "8.33"},
            {"rate": 20, "amount": "1.67", "base": "8.33"},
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


def _deduction_line(*, label: str, unit_price: str, rate: float, total: str) -> dict[str, Any]:
    # D-11 : acompte deja verse = quantite -1 et prix unitaire POSITIF (BR-27 interdit le prix negatif).
    return {
        "description": label,
        "quantity": "-1",
        "unitPrice": unit_price,
        "vatRate": rate,
        "lineTotal": total,
    }


def _payload_normal_deposit_deduction() -> dict[str, Any]:
    # 1 x 1000.00 @ 20 % moins un acompte de 300.00 HT : HT 700.00, TVA 140.00, TTC 840.00.
    return _payload(
        invoice_number="FA-2026-0006",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Forfait",
                "quantity": "1",
                "unitPrice": "1000.00",
                "vatRate": 20,
                "lineTotal": "1000.00",
            },
            _deduction_line(
                label="Acompte déjà versé (15/03/2026)", unit_price="300.00", rate=20, total="-300.00"
            ),
        ],
        ht="700.00",
        vat="140.00",
        ttc="840.00",
        regime="NORMAL",
        tva=[{"rate": 20, "amount": "140.00", "base": "700.00"}],
        legal_mention=None,
    )


def _payload_normal_multi_deposit_deduction() -> dict[str, Any]:
    # 600.00 @ 20 % + 400.00 @ 10 %, acompte deduit par groupe (180.00 @ 20 %, 120.00 @ 10 %) :
    # @10 % base 280.00 TVA 28.00 ; @20 % base 420.00 TVA 84.00 -> HT 700.00, TVA 112.00, TTC 812.00.
    return _payload(
        invoice_number="FA-2026-0007",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Conception",
                "quantity": "1",
                "unitPrice": "600.00",
                "vatRate": 20,
                "lineTotal": "600.00",
            },
            {
                "description": "Support imprime",
                "quantity": "1",
                "unitPrice": "400.00",
                "vatRate": 10,
                "lineTotal": "400.00",
            },
            _deduction_line(
                label="Acompte déjà versé (15/03/2026)", unit_price="180.00", rate=20, total="-180.00"
            ),
            _deduction_line(
                label="Acompte déjà versé (15/03/2026)", unit_price="120.00", rate=10, total="-120.00"
            ),
        ],
        ht="700.00",
        vat="112.00",
        ttc="812.00",
        regime="NORMAL",
        tva=[
            {"rate": 10, "amount": "28.00", "base": "280.00"},
            {"rate": 20, "amount": "84.00", "base": "420.00"},
        ],
        legal_mention=None,
    )


def _payload_net_zero_deduction() -> dict[str, Any]:
    # Budget entierement regle par acompte + solde : 1000.00 - 1000.00 @ 20 % -> HT/TVA/TTC a 0.00,
    # le groupe de TVA reste present (base 0.00, montant 0.00).
    return _payload(
        invoice_number="FA-2026-0008",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Forfait",
                "quantity": "1",
                "unitPrice": "1000.00",
                "vatRate": 20,
                "lineTotal": "1000.00",
            },
            _deduction_line(
                label="Acompte déjà versé (15/03/2026)", unit_price="1000.00", rate=20, total="-1000.00"
            ),
        ],
        ht="0.00",
        vat="0.00",
        ttc="0.00",
        regime="NORMAL",
        tva=[{"rate": 20, "amount": "0.00", "base": "0.00"}],
        legal_mention=None,
    )


_DELIVERY = {"street": "3 rue du Dépôt", "postalCode": "13001", "city": "Marseille", "country": "FR"}


def _payload_services() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["operationCategory"] = "SERVICES"
    return payload


def _payload_biens_livraison() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["operationCategory"] = "GOODS"
    payload["deliveryAddress"] = copy.deepcopy(_DELIVERY)
    return payload


def _payload_mixte_debits() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["operationCategory"] = "MIXED"
    payload["vatOnDebitsApplies"] = True
    return payload


def _payload_client_public() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["operationCategory"] = "SERVICES"
    payload["buyer"].update({"siren": "732829320", "siret": "73282932000009", "routingAddress": "732829320"})
    return payload


def _payload_client_etranger() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["operationCategory"] = "SERVICES"
    payload["buyer"].update({"country": "BE", "siren": None, "siret": None, "routingAddress": None})
    return payload


def _payload_avoir_services() -> dict[str, Any]:
    # Avoir : montants et quantite negatifs, memes identites que `services`.
    payload = _payload_services()
    payload["docType"] = "CREDIT_NOTE"
    payload["lines"] = [
        {
            "description": "Prestation de conseil",
            "quantity": "-5",
            "unitPrice": "19.99",
            "vatRate": 20,
            "lineTotal": "-99.95",
        }
    ]
    payload["vatSnapshot"] = {
        "ht": "-99.95",
        "ttc": "-119.94",
        "regime": "NORMAL",
        "legalMention": None,
        "tva": [{"rate": 20, "amount": "-19.99", "base": "-99.95"}],
    }
    payload.update({"htTotal": "-99.95", "vatTotal": "-19.99", "ttcTotal": "-119.94"})
    return payload


def _payload_contract_reference() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["seller"].update({"siren": "552100554", "siret": "55210055400005", "routingAddress": "552100554_FACT"})
    payload["buyer"].update({"siren": "732829320", "siret": "73282932000009", "routingAddress": "732829320"})
    payload["operationCategory"] = "MIXED"
    payload["deliveryAddress"] = copy.deepcopy(_DELIVERY)
    payload["vatOnDebitsApplies"] = True
    return payload


_BUILDERS = {
    "normal_mono": _payload_normal_mono,
    "normal_multi": _payload_normal_multi,
    "normal_multi_fractional": _payload_normal_multi_fractional,
    "franchise": _payload_franchise,
    "intracom": _payload_intracom,
    "normal_deposit_deduction": _payload_normal_deposit_deduction,
    "normal_multi_deposit_deduction": _payload_normal_multi_deposit_deduction,
    "net_zero": _payload_net_zero_deduction,
    "services": _payload_services,
    "biens_livraison": _payload_biens_livraison,
    "mixte_debits": _payload_mixte_debits,
    "client_public": _payload_client_public,
    "client_etranger": _payload_client_etranger,
    "avoir_services": _payload_avoir_services,
    "contract_reference": _payload_contract_reference,
}


@pytest.fixture(params=REGIME_FIXTURE_IDS)
def regime_payload(request: pytest.FixtureRequest) -> dict[str, Any]:
    """Each regime / deposit-deduction payload in turn (parametrized fixture)."""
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
