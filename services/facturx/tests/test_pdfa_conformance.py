"""FX-01 Wave 0 conformance gate: base -> embed -> Factur-X PDF/A-3b is valid.

Runs the full spike pipeline and asserts the produced Factur-X file passes the
real `verapdf -f 3b` gate, carries the EN16931 profile, and uses
`/AFRelationship == Alternative`. veraPDF / WeasyPrint / factur-x live only in
the service Docker image, so this test is container-only (inherently >30s) and
is the blocking gate the whole phase depends on.
"""

from __future__ import annotations

import shutil
import subprocess

import pytest

from app.cii import build_cii_xml
from app.embed import embed_facturx
from app.models import InvoicePayload
from app.render import render_pdfa3b


@pytest.fixture
def facturx_pdf(sample_payload: dict) -> bytes:
    """Run the full pipeline: base PDF/A-3b -> CII -> embedded Factur-X."""
    payload = InvoicePayload(**sample_payload)
    base = render_pdfa3b(payload.model_dump())
    cii = build_cii_xml(payload)
    return embed_facturx(base, cii)


def test_facturx_passes_verapdf_3b(facturx_pdf: bytes, tmp_path) -> None:
    """The Factur-X file passes `verapdf -f 3b` (PDF/A-3b conformance, FX-01)."""
    verapdf = shutil.which("verapdf")
    assert verapdf, "verapdf must be on PATH (run inside the service image)"

    out = tmp_path / "facturx.pdf"
    out.write_bytes(facturx_pdf)

    result = subprocess.run(
        [verapdf, "-f", "3b", str(out)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, (
        f"veraPDF -f 3b FAILED (exit {result.returncode}):\n"
        f"STDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}"
    )
    assert 'compliant="true"' in result.stdout or "PASS" in result.stdout.upper()


def test_afrelationship_is_alternative(facturx_pdf: bytes) -> None:
    """The embedded XML is attached with /AFRelationship = Alternative."""
    # The Filespec dictionary is uncompressed plaintext in the PDF body; the
    # name is escaped (factur\055x\056xml), so match the AFRelationship key.
    assert b"/AFRelationship /Alternative" in facturx_pdf, (
        "AFRelationship must be Alternative (lib defaults to Data)"
    )


def test_profile_is_en16931(facturx_pdf: bytes) -> None:
    """The embedded Factur-X XML declares the EN16931 profile (guideline ID)."""
    # XMP metadata lives in a FlateDecode stream, so grep the produced bytes is
    # unreliable — extract the embedded XML back and assert the EN16931 guideline.
    from facturx import get_xml_from_pdf

    filename, xml_bytes = get_xml_from_pdf(facturx_pdf)
    assert filename == "factur-x.xml", f"unexpected attachment name: {filename}"
    assert b"urn:cen.eu:en16931:2017" in xml_bytes, "profile must be EN16931"


def test_every_regime_passes_verapdf_3b(regime_payload: dict, tmp_path) -> None:
    """NORMAL mono/multi, FRANCHISE and INTRACOM Factur-X files all pass `verapdf -f 3b`."""
    verapdf = shutil.which("verapdf")
    assert verapdf, "verapdf must be on PATH (run inside the service image)"

    payload = InvoicePayload(**regime_payload)
    pdf = embed_facturx(render_pdfa3b(payload.model_dump()), build_cii_xml(payload))
    out = tmp_path / "facturx.pdf"
    out.write_bytes(pdf)

    result = subprocess.run(
        [verapdf, "-f", "3b", str(out)], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, f"veraPDF failed:\n{result.stdout}\n{result.stderr}"
