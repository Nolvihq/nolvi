"""Layout of the rendered PDF (needs WeasyPrint: runs in the service image, skipped on the host)."""

from __future__ import annotations

import io
from typing import Any

import pytest
from pypdf import PdfReader

from app.models import InvoicePayload
from app.render import render_pdfa3b_weasyprint

try:
    import weasyprint  # noqa: F401

    HAS_RENDER_STACK = True
except (ImportError, OSError):  # OSError when pango/cairo are missing
    HAS_RENDER_STACK = False

pytestmark = pytest.mark.skipif(
    not HAS_RENDER_STACK,
    reason="WeasyPrint native libs only exist in the service image",
)


def _page_lines(payload: dict[str, Any]) -> list[str]:
    pdf = render_pdfa3b_weasyprint(InvoicePayload(**payload).model_dump())
    text = "\n".join(page.extract_text() for page in PdfReader(io.BytesIO(pdf)).pages)
    return [line.strip() for line in text.splitlines()]


def test_amounts_of_four_digits_and_more_stay_on_one_line(make_payload: Any) -> None:
    text = " ".join(_page_lines(make_payload("solde_mixte")))
    assert "1000.00" in text
    assert "-250.00" in text
    assert "-300.00" in text


def test_a_line_description_is_never_split_across_pages(make_payload: Any) -> None:
    payload = make_payload("solde_mixte")
    payload["lines"] = [
        {
            "description": f"Ligne de prestation détaillée numéro {i}, avec un libellé assez long pour tester le retour à la ligne",
            "quantity": "0",
            "unitPrice": "0.00",
            "vatRate": 20,
            "lineTotal": "0.00",
        }
        for i in range(1, 46)
    ] + payload["lines"]
    pdf = render_pdfa3b_weasyprint(InvoicePayload(**payload).model_dump())
    pages = PdfReader(io.BytesIO(pdf)).pages
    assert len(pages) > 1
    for page in pages:
        text = " ".join(page.extract_text().split())
        descriptions = sum(f"numéro {i}," in text for i in range(1, 46))
        assert text.count("0 0.00 20 0.00") == descriptions


def test_numeric_headers_stay_on_one_line(make_payload: Any) -> None:
    lines = _page_lines(make_payload("solde_mixte"))
    header = next(line for line in lines if line.startswith("Description"))
    assert "Qté" in header
    assert "PU HT" in header
    assert "Total HT" in header
