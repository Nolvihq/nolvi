"""Unit tests for Factur-X render helper functions."""

import pytest

from app.render import _fr_date, _en_date, _doc_date, _legal_id


# 1. French date formatting
def test_fr_date():
    assert _fr_date("20260705") == "05/07/2026"


@pytest.mark.parametrize("value", [None, ""])
def test_fr_date_empty_values(value):
    assert _fr_date(value) == ""


# 2. English date formatting - all 12 months
@pytest.mark.parametrize(
    ("month", "expected"),
    [
        ("01", "5 January 2026"),
        ("02", "5 February 2026"),
        ("03", "5 March 2026"),
        ("04", "5 April 2026"),
        ("05", "5 May 2026"),
        ("06", "5 June 2026"),
        ("07", "5 July 2026"),
        ("08", "5 August 2026"),
        ("09", "5 September 2026"),
        ("10", "5 October 2026"),
        ("11", "5 November 2026"),
        ("12", "5 December 2026"),
    ],
)
def test_en_date_all_months(month, expected):
    assert _en_date(f"2026{month}05") == expected


@pytest.mark.parametrize("value", [None, ""])
def test_en_date_empty_values(value):
    assert _en_date(value) == ""


# 3. Document date formatting based on locale
def test_doc_date_english_locale():
    assert _doc_date("20260705", "en") == "5 July 2026"


def test_doc_date_french_locale():
    assert _doc_date("20260705", "fr") == "05/07/2026"


def test_doc_date_default_locale():
    assert _doc_date("20260705") == "05/07/2026"


def test_doc_date_unknown_locale():
    assert _doc_date("20260705", "de") == "05/07/2026"


@pytest.mark.parametrize("value", [None, ""])
def test_doc_date_empty_values(value):
    assert _doc_date(value) == ""


# 4. SIREN and SIRET legal ID formatting
def test_legal_id_siren():
    assert _legal_id("123456789") == "123 456 789"


def test_legal_id_siret():
    assert _legal_id("12345678901234") == "123 456 789 01234"


@pytest.mark.parametrize(
    "value",
    [
        "12345ABCD",
        "12345",
        "12345678",
        "1234567890123",
        "123456789012345",
    ],
)
def test_legal_id_invalid_values(value):
    assert _legal_id(value) == value


def test_legal_id_none():
    assert _legal_id(None) == ""
