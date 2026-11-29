"""Phase 6 criterion 5: every document sent to the PA passes the PDF gate on the PDF itself.

Each document type Kessel transmits (deposit 386, final 380, credit notes 381 and 503,
reform invoices) is rendered through `POST /facturx/generate`, then:
  - the PDF passes the real `verapdf -f 3b` (PDF/A-3b) gate,
  - the XML re-extracted from the PDF passes the EN16931 schematron (`base`),
  - for French buyers it also passes the French CTC schematron (`fr-ctc`),
  - the XMP declares the profile `EN 16931` (never MINIMUM, BASIC WL, BASIC or EXTENDED).

Until now veraPDF ran only on the regime fixtures (`test_pdfa_conformance.py`) and the
phase 3 fixtures were validated on XML only. veraPDF, WeasyPrint and saxonche live only in
the service Docker image: this module is container-only. Outputs are written to
`tests/out/pa_<id>.pdf` (gitignored); the `pa_` prefix keeps them apart from the outputs
of `test_pdfa_conformance.py`.
"""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
from facturx import get_xml_from_pdf, xml_check_schematron
from fastapi.testclient import TestClient
from pypdf import PdfReader

from app.main import app

OUT_DIR = Path(__file__).parent / "out"
FORBIDDEN_PROFILES = ("MINIMUM", "BASIC WL", "BASIC", "EXTENDED")

PA_DOCUMENT_IDS = (
    # Phase 3: deposit invoices (386), final invoices after deposit (380), credit notes (503, 381).
    "depot_paye",
    "depot_paye_debits",
    "solde_deux_taux",
    "solde_plafonne",
    "solde_reste",
    "solde_net_zero",
    "solde_historique",
    "solde_mixte",
    "solde_centime",
    "avoir_depot",
    "avoir_solde",
    "avoir_services",
    # Reform invoices.
    "services",
    "biens_livraison",
    "mixte_debits",
    "client_public",
    "client_etranger",
)
# The fr-ctc schematron applies to French buyers only (see test_reform_fields.py).
FR_CTC_EXCLUDED = ("client_etranger",)

_client = TestClient(app)
_cache: dict[str, bytes] = {}


@pytest.fixture
def pa_pdf(document_id: str, make_payload: Any) -> bytes:
    """Factur-X bytes from the endpoint, built once per document and written to tests/out/."""
    if document_id not in _cache:
        res = _client.post("/facturx/generate", json=make_payload(document_id))
        assert res.status_code == 200, res.text
        assert res.headers["content-type"] == "application/pdf"
        _cache[document_id] = res.content
        OUT_DIR.mkdir(exist_ok=True)
        (OUT_DIR / f"pa_{document_id}.pdf").write_bytes(res.content)
    return _cache[document_id]


@pytest.mark.parametrize("document_id", PA_DOCUMENT_IDS)
def test_pa_document_passes_verapdf_3b(pa_pdf: bytes, document_id: str) -> None:
    """`verapdf -f 3b` exits 0 on the Factur-X of every transmitted document."""
    verapdf = shutil.which("verapdf")
    assert verapdf, "verapdf must be on PATH (run inside the service image)"

    result = subprocess.run(
        [verapdf, "-f", "3b", str(OUT_DIR / f"pa_{document_id}.pdf")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, (
        f"veraPDF -f 3b FAILED for {document_id} (exit {result.returncode}):\n"
        f"STDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
    )
    assert 'isCompliant="true"' in result.stdout
    assert 'nonCompliant="0"' in result.stdout


@pytest.mark.parametrize("document_id", PA_DOCUMENT_IDS)
def test_pa_document_xml_passes_base_schematron(pa_pdf: bytes, document_id: str) -> None:
    """The XML extracted from the PDF passes the EN16931 schematron (option base)."""
    filename, xml_bytes = get_xml_from_pdf(pa_pdf)
    assert filename == "factur-x.xml"
    assert xml_check_schematron(xml_bytes, check_option="base") is True


@pytest.mark.parametrize("document_id", PA_DOCUMENT_IDS)
def test_pa_document_xml_passes_fr_ctc_schematron(pa_pdf: bytes, document_id: str) -> None:
    """The XML extracted from the PDF passes the French CTC schematron (French buyers)."""
    if document_id in FR_CTC_EXCLUDED:
        pytest.skip(f"{document_id}: foreign buyer, the fr-ctc schematron does not apply")
    _, xml_bytes = get_xml_from_pdf(pa_pdf)
    assert xml_check_schematron(xml_bytes, check_option="fr-ctc") is True


@pytest.mark.parametrize("document_id", PA_DOCUMENT_IDS)
def test_pa_document_declares_en16931_profile(pa_pdf: bytes, document_id: str) -> None:
    """XMP declares ConformanceLevel EN 16931 and no forbidden profile."""
    reader = PdfReader(str(OUT_DIR / f"pa_{document_id}.pdf"))
    xmp = reader.trailer["/Root"]["/Metadata"].get_object().get_data().decode("utf-8")
    levels = re.findall(r"<fx:ConformanceLevel>([^<]*)</fx:ConformanceLevel>", xmp)
    assert levels == ["EN 16931"], f"unexpected ConformanceLevel(s) for {document_id}: {levels}"
    for forbidden in FORBIDDEN_PROFILES:
        assert forbidden not in levels
