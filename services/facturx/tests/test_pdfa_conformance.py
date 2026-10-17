"""FX-01 conformance gate over every regime fixture, through the HTTP surface.

For NORMAL mono/multi-rate, FRANCHISE and INTRACOM, the Factur-X returned by
`POST /facturx/generate` must:
  - pass the real `verapdf -f 3b` (PDF/A-3b) gate,
  - carry XML that passes the EN16931 schematron (and the build did not raise),
  - attach it with `/AFRelationship /Alternative`,
  - declare the XMP profile `fx:ConformanceLevel = EN 16931` (never MINIMUM/BASIC WL).

veraPDF / WeasyPrint / saxonche live only in the service Docker image: this module
is container-only and is the blocking gate of the phase. Outputs are written to
`tests/out/<regime>.pdf` (gitignored) for manual inspection.
"""

from __future__ import annotations

import io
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

_client = TestClient(app)
_cache: dict[str, bytes] = {}


@pytest.fixture
def regime_id(request: pytest.FixtureRequest, regime_payload: dict[str, Any]) -> str:
    """Fixture id of the current regime (normal_mono, normal_multi, franchise, intracom)."""
    return request.node.callspec.params["regime_payload"]


@pytest.fixture
def facturx_pdf(regime_id: str, regime_payload: dict[str, Any]) -> bytes:
    """Factur-X bytes from the endpoint, built once per regime and written to tests/out/."""
    if regime_id not in _cache:
        res = _client.post("/facturx/generate", json=regime_payload)
        assert res.status_code == 200, res.text
        assert res.headers["content-type"] == "application/pdf"
        _cache[regime_id] = res.content
        OUT_DIR.mkdir(exist_ok=True)
        (OUT_DIR / f"{regime_id}.pdf").write_bytes(res.content)
    return _cache[regime_id]


def _xmp_text(reader: PdfReader) -> str:
    metadata = reader.trailer["/Root"]["/Metadata"].get_object()
    return metadata.get_data().decode("utf-8")


def test_verapdf_3b_passes(facturx_pdf: bytes, regime_id: str) -> None:
    """`verapdf -f 3b` exits 0 on the Factur-X of every regime."""
    verapdf = shutil.which("verapdf")
    assert verapdf, "verapdf must be on PATH (run inside the service image)"

    result = subprocess.run(
        [verapdf, "-f", "3b", str(OUT_DIR / f"{regime_id}.pdf")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, (
        f"veraPDF -f 3b FAILED for {regime_id} (exit {result.returncode}):\n"
        f"STDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
    )
    assert 'isCompliant="true"' in result.stdout
    assert 'nonCompliant="0"' in result.stdout


def test_embedded_xml_passes_schematron(facturx_pdf: bytes) -> None:
    """The XML re-extracted from the PDF passes the EN16931 schematron."""
    filename, xml_bytes = get_xml_from_pdf(facturx_pdf)
    assert filename == "factur-x.xml"
    assert xml_check_schematron(xml_bytes) is True


def test_afrelationship_is_alternative(facturx_pdf: bytes) -> None:
    """Every embedded file is attached with /AFRelationship == /Alternative."""
    reader = PdfReader(io.BytesIO(facturx_pdf))
    associated = reader.trailer["/Root"]["/AF"]
    assert len(associated) == 1
    spec = associated[0].get_object()
    assert spec["/AFRelationship"] == "/Alternative"
    assert spec["/F"] == "factur-x.xml"
    assert spec["/EF"]["/F"].get_object()["/Subtype"] == "/text/xml"


def test_profile_is_en16931_not_minimum_or_basic(facturx_pdf: bytes) -> None:
    """XMP declares ConformanceLevel EN 16931, and the CII guideline is EN16931."""
    xmp = _xmp_text(PdfReader(io.BytesIO(facturx_pdf)))
    levels = re.findall(r"<fx:ConformanceLevel>([^<]*)</fx:ConformanceLevel>", xmp)
    assert levels == ["EN 16931"], f"unexpected ConformanceLevel(s): {levels}"
    for forbidden in FORBIDDEN_PROFILES:
        assert forbidden not in levels

    _, xml_bytes = get_xml_from_pdf(facturx_pdf)
    assert b"urn:cen.eu:en16931:2017" in xml_bytes
    assert b"minimum" not in xml_bytes.lower()
    assert b"basicwl" not in xml_bytes.lower()


def test_pdf_is_declared_pdfa3b_in_xmp(facturx_pdf: bytes) -> None:
    """XMP carries pdfaid part 3 / conformance B."""
    xmp = _xmp_text(PdfReader(io.BytesIO(facturx_pdf)))
    assert re.search(r"pdfaid:part(>|=\")3", xmp), xmp
    assert re.search(r"pdfaid:conformance(>|=\")B", xmp), xmp
