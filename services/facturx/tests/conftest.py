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

_FRANCHISE_MENTION = "TVA non applicable, art. 293 B du CGI"
_INTRACOM_MENTION = "Autoliquidation : TVA due par le preneur"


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
    doc_type: str = "INVOICE",
) -> dict[str, Any]:
    return {
        "invoiceNumber": invoice_number,
        "issuedAt": "2026-07-05T09:30:00.000Z",
        "docType": doc_type,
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
    payload["priorInvoices"] = [{"number": "FA-2026-0003", "issuedAt": "20260705"}]  # BG-3 (BR-FR-CO-05)
    return payload

def _reprise(label: str, unit_price: str, rate: float) -> dict[str, Any]:
    # D-07 (forme beta) : reprise d'acompte = ligne quantite -1, prix positif, total negatif.
    return _deduction_line(label=label, unit_price=unit_price, rate=rate, total=f"-{unit_price}")


def _forfait(price: str) -> dict[str, Any]:
    return {"description": "Forfait", "quantity": "1", "unitPrice": price, "vatRate": 20, "lineTotal": price}


def _balance_payload(
    *,
    lines: list[dict[str, Any]],
    ht: str,
    vat: str,
    ttc: str,
    tva: list[dict[str, Any]],
    prior: list[tuple[str, str]],
) -> dict[str, Any]:
    """Facture de solde (380, cadre S4) : totaux litteraux, un BG-3 par acompte numerote, sans BT-113."""
    payload = _payload(
        invoice_number="FA-2026-0100",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=lines,
        ht=ht,
        vat=vat,
        ttc=ttc,
        regime="NORMAL",
        tva=tva,
        legal_mention=None,
        operation_category="SERVICES",
    )
    payload["billingRole"] = "FINAL_AFTER_DEPOSIT"
    payload["priorInvoices"] = [{"number": number, "issuedAt": issued} for number, issued in prior]
    return payload


def _single_rate_balance(
    *, lines: list[dict[str, Any]], ht: str, vat: str, ttc: str, prior: list[tuple[str, str]]
) -> dict[str, Any]:
    tva = [{"rate": 20, "amount": vat, "base": ht}]
    return _balance_payload(lines=lines, ht=ht, vat=vat, ttc=ttc, tva=tva, prior=prior)


_HISTORIC_LABEL = "Acompte versé le 15/03/2026 (encaissé avant facturation des acomptes)"


def _payload_depot_paye() -> dict[str, Any]:
    # Acompte encaisse le 01/07 avant facturation : 500.00 HT @ 20 %, TTC 600.00 = encaisse (BR-FR-CO-09).
    payload = _payload(
        invoice_number="FA-2026-0010",
        seller=_seller(vat_number="FR12912345678"),
        buyer=_buyer(),
        lines=[
            {
                "description": "Acompte sur prestation (TVA 20 %)",
                "quantity": "1",
                "unitPrice": "500.00",
                "vatRate": 20,
                "lineTotal": "500.00",
            }
        ],
        ht="500.00",
        vat="100.00",
        ttc="600.00",
        regime="NORMAL",
        tva=[{"rate": 20, "amount": "100.00", "base": "500.00"}],
        legal_mention=None,
        operation_category="SERVICES",
    )
    payload.update(
        {
            "billingRole": "DEPOSIT_PAID",
            "paidAmount": "600.00",
            "duePayableAmount": "0.00",
            "deposit": {"collectedAt": "2026-07-01", "collectedAmount": "600.00", "gapAmount": "0.00"},
        }
    )
    return payload


def _payload_depot_paye_debits() -> dict[str, Any]:
    payload = _payload_depot_paye()
    payload["vatOnDebitsApplies"] = True
    return payload


def _payload_solde_deux_taux() -> dict[str, Any]:
    # beta-1 : 600.00 @ 20 % + 400.00 @ 5,5 %, deux acomptes numerotes repris par taux.
    # @5,5 % base 240.00 TVA 13.20 ; @20 % base 360.00 TVA 72.00 -> HT 600.00, TVA 85.20, TTC 685.20.
    return _balance_payload(
        lines=[
            {"description": "Conception", "quantity": "1", "unitPrice": "600.00", "vatRate": 20, "lineTotal": "600.00"},
            {
                "description": "Support imprime",
                "quantity": "1",
                "unitPrice": "400.00",
                "vatRate": 5.5,
                "lineTotal": "400.00",
            },
            _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %)", "180.00", 20),
            _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (5,5 %)", "120.00", 5.5),
            _reprise("Reprise acompte FA-2026-0002 du 05/11/2026 (20 %)", "60.00", 20),
            _reprise("Reprise acompte FA-2026-0002 du 05/11/2026 (5,5 %)", "40.00", 5.5),
        ],
        ht="600.00",
        vat="85.20",
        ttc="685.20",
        tva=[
            {"rate": 5.5, "amount": "13.20", "base": "240.00"},
            {"rate": 20, "amount": "72.00", "base": "360.00"},
        ],
        prior=[("FA-2026-0001", "20261101"), ("FA-2026-0002", "20261105")],
    )


def _payload_solde_plafonne() -> dict[str, Any]:
    # beta-2a : facture de 300.00 HT, acompte restant 1000.00 HT -> reprise plafonnee a 300.00, net 0.
    return _single_rate_balance(
        lines=[_forfait("300.00"), _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %)", "300.00", 20)],
        ht="0.00",
        vat="0.00",
        ttc="0.00",
        prior=[("FA-2026-0001", "20261101")],
    )


def _payload_solde_reste() -> dict[str, Any]:
    # beta-2b : reprise du reste (700.00) sur 900.00 HT -> net 200.00 HT.
    return _single_rate_balance(
        lines=[_forfait("900.00"), _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %, solde)", "700.00", 20)],
        ht="200.00",
        vat="40.00",
        ttc="240.00",
        prior=[("FA-2026-0001", "20261101")],
    )


def _payload_solde_net_zero() -> dict[str, Any]:
    # beta-3 : 1000.00 - 600.00 - 400.00, deux acomptes numerotes, BG-3 x2.
    return _single_rate_balance(
        lines=[
            _forfait("1000.00"),
            _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %)", "600.00", 20),
            _reprise("Reprise acompte FA-2026-0002 du 05/11/2026 (20 %)", "400.00", 20),
        ],
        ht="0.00",
        vat="0.00",
        ttc="0.00",
        prior=[("FA-2026-0001", "20261101"), ("FA-2026-0002", "20261105")],
    )


def _payload_solde_historique() -> dict[str, Any]:
    # beta-4 / D-18 : acompte historique repris, ni numero ni BG-3, cadre S4 des qu'une reprise existe.
    return _single_rate_balance(
        lines=[_forfait("1000.00"), _reprise(_HISTORIC_LABEL, "300.00", 20)],
        ht="700.00",
        vat="140.00",
        ttc="840.00",
        prior=[],
    )


def _payload_solde_mixte() -> dict[str, Any]:
    # beta-5 : un acompte numerote (BG-3 x1) et un acompte historique (sans BG-3). Base 450.00.
    return _single_rate_balance(
        lines=[
            _forfait("1000.00"),
            _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %)", "250.00", 20),
            _reprise(_HISTORIC_LABEL, "300.00", 20),
        ],
        ht="450.00",
        vat="90.00",
        ttc="540.00",
        prior=[("FA-2026-0001", "20261101")],
    )


def _payload_solde_centime() -> dict[str, Any]:
    # beta-6 : acompte 100.01 TTC = 83.34 HT + 16.67 TVA repris sur 1000.00 HT : base 916.66, TVA 183.33.
    return _single_rate_balance(
        lines=[_forfait("1000.00"), _reprise("Reprise acompte FA-2026-0001 du 01/11/2026 (20 %)", "83.34", 20)],
        ht="916.66",
        vat="183.33",
        ttc="1099.99",
        prior=[("FA-2026-0001", "20261101")],
    )


def _payload_avoir_depot() -> dict[str, Any]:
    # D-20 : avoir total sur la facture d'acompte FA-2026-0010 (503, cadre S1, BG-3 x1).
    payload = _payload_avoir_services()
    payload["billingRole"] = "DEPOSIT_CREDIT_NOTE"
    payload["lines"] = [
        {
            "description": "Acompte sur prestation (TVA 20 %)",
            "quantity": "-1",
            "unitPrice": "500.00",
            "vatRate": 20,
            "lineTotal": "-500.00",
        }
    ]
    payload["vatSnapshot"] = {
        "ht": "-500.00",
        "ttc": "-600.00",
        "regime": "NORMAL",
        "legalMention": None,
        "tva": [{"rate": 20, "amount": "-100.00", "base": "-500.00"}],
    }
    payload.update({"htTotal": "-500.00", "vatTotal": "-100.00", "ttcTotal": "-600.00"})
    payload["priorInvoices"] = [{"number": "FA-2026-0010", "issuedAt": "20260705"}]
    return payload


def _payload_avoir_solde() -> dict[str, Any]:
    # D-21 : avoir total du solde beta-2b (900.00 - 700.00 repris = 200.00 HT), cadre S4, BG-3 vers le solde.
    payload = _payload_avoir_services()
    payload["billingRole"] = "FINAL_AFTER_DEPOSIT"
    payload["lines"] = [
        {"description": "Forfait", "quantity": "-1", "unitPrice": "900.00", "vatRate": 20, "lineTotal": "-900.00"},
        {
            "description": "Reprise acompte FA-2026-0001 du 01/11/2026 (20 %, solde)",
            "quantity": "1",
            "unitPrice": "700.00",
            "vatRate": 20,
            "lineTotal": "700.00",
        },
    ]
    payload["vatSnapshot"] = {
        "ht": "-200.00",
        "ttc": "-240.00",
        "regime": "NORMAL",
        "legalMention": None,
        "tva": [{"rate": 20, "amount": "-40.00", "base": "-200.00"}],
    }
    payload.update({"htTotal": "-200.00", "vatTotal": "-40.00", "ttcTotal": "-240.00"})
    payload["priorInvoices"] = [{"number": "FA-2026-0100", "issuedAt": "20261120"}]
    return payload


def _payload_contract_reference() -> dict[str, Any]:
    payload = _payload_normal_mono()
    payload["seller"].update({"siren": "552100554", "siret": "55210055400005", "routingAddress": "552100554_FACT"})
    payload["buyer"].update({"siren": "732829320", "siret": "73282932000009", "routingAddress": "732829320"})
    payload["operationCategory"] = "MIXED"
    payload["deliveryAddress"] = copy.deepcopy(_DELIVERY)
    payload["vatOnDebitsApplies"] = True
    payload["buyerReference"] = "SERV-01"  # BT-10 (D-15)
    payload["orderReference"] = "EJ-2026-0042"  # BT-13 (D-15)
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
    "depot_paye": _payload_depot_paye,
    "depot_paye_debits": _payload_depot_paye_debits,
    "solde_deux_taux": _payload_solde_deux_taux,
    "solde_plafonne": _payload_solde_plafonne,
    "solde_reste": _payload_solde_reste,
    "solde_net_zero": _payload_solde_net_zero,
    "solde_historique": _payload_solde_historique,
    "solde_mixte": _payload_solde_mixte,
    "solde_centime": _payload_solde_centime,
    "avoir_depot": _payload_avoir_depot,
    "avoir_solde": _payload_avoir_solde,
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
