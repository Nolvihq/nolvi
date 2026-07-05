"""Shared pytest fixtures for the Factur-X microservice.

The `sample_payload` here is a throwaway, minimal-but-EN16931-valid invoice
used by the Wave 0 conformance spike. Plan 03-04 replaces it with
regime-parametrized fixtures (NORMAL / FRANCHISE / INTRACOM, mono/multi-rate).
All monetary values are strings, precomputed by NestJS (never recomputed here).
"""

from __future__ import annotations

import pytest


@pytest.fixture
def sample_payload() -> dict:
    """A minimal EN16931-valid NORMAL-regime invoice (one line @ 20%).

    Seller: name + SIREN + FR postal address (BR-08/09, BR-CO-26).
    Buyer:  name + FR country (BR-11).
    Totals precomputed: HT 100.00, VAT 20.00 @ 20%, TTC 120.00.
    """
    return {
        "invoiceNumber": "FA-2026-0001",
        "issuedAt": "20260705",
        "dueDate": "20260804",
        "docType": "INVOICE",
        "currency": "EUR",
        "regime": "NORMAL",
        "seller": {
            "name": "Kessel SAS",
            "siren": "912345678",
            "vatNumber": "FR12912345678",
            "street": "10 Rue de la Paix",
            "postalCode": "75002",
            "city": "Paris",
            "country": "FR",
        },
        "buyer": {
            "name": "Client Exemple SARL",
            "siren": "852147963",
            "street": "5 Avenue des Champs",
            "postalCode": "69001",
            "city": "Lyon",
            "country": "FR",
        },
        "lines": [
            {
                "description": "Prestation de conseil",
                "quantity": "1",
                "unitPrice": "100.00",
                "vatRate": "20",
                "lineTotal": "100.00",
            }
        ],
        "vatSnapshot": {
            "tva": [
                {"rate": "20", "base": "100.00", "amount": "20.00", "category": "S"}
            ]
        },
        "htTotal": "100.00",
        "vatTotal": "20.00",
        "ttcTotal": "120.00",
    }
