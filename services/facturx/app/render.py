"""Base PDF/A-3b rendering for the Factur-X pipeline.

WeasyPrint produces the base PDF/A-3b (no attachment — factur-x embeds the XML
later, Pitfall 6). If WeasyPrint output ever fails `verapdf -f 3b`, the OQ-1
fallback re-flows the same PDF through Ghostscript `-dPDFA=3`; it is selected
via the `FACTURX_BASE_ENGINE` env flag (default: `weasyprint`).

Heavy native imports (WeasyPrint -> pango/cairo) are done lazily so this module
can be imported on a host without the GTK stack.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path

from jinja2 import Environment, FileSystemLoader, select_autoescape

_TEMPLATE_DIR = Path(__file__).parent / "templates"

_jinja = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=select_autoescape(["html", "j2"]),
)


def _fr_date(yyyymmdd: str | None) -> str:
    """Display a CII format-102 date (YYYYMMDD) as DD/MM/YYYY."""
    if not yyyymmdd:
        return ""
    return f"{yyyymmdd[6:8]}/{yyyymmdd[4:6]}/{yyyymmdd[0:4]}"


_jinja.filters["fr_date"] = _fr_date


def _blocking_url_fetcher(url: str, *_args: object, **_kwargs: object) -> dict:
    """Refuse every external resource fetch (SSRF mitigation, T-3-01).

    The invoice template is fully autonomous (inline CSS, no remote fonts or
    images), so WeasyPrint should never need to fetch anything. Any attempt is
    a red flag and is denied.
    """
    raise ValueError(f"External resource fetch blocked (SSRF guard): {url!r}")


def render_html(payload: dict) -> str:
    """Render the Jinja2 invoice template to an HTML string."""
    template = _jinja.get_template("invoice.html.j2")
    return template.render(**payload)


def render_pdfa3b_weasyprint(payload: dict) -> bytes:
    """Render the base PDF/A-3b with WeasyPrint (no attachment)."""
    from weasyprint import HTML  # lazy: pulls pango/cairo, container-only

    html = render_html(payload)
    return HTML(string=html, url_fetcher=_blocking_url_fetcher).write_pdf(
        pdf_variant="pdf/a-3b"
    )


def render_pdfa3b_ghostscript(payload: dict) -> bytes:
    """OQ-1 fallback: base PDF via WeasyPrint, re-flowed to PDF/A-3 by Ghostscript.

    Only used when `FACTURX_BASE_ENGINE=ghostscript`. Requires `gs` on PATH
    (present in the service image, never on the host).
    """
    from weasyprint import HTML  # lazy

    html = render_html(payload)
    raw_pdf = HTML(string=html, url_fetcher=_blocking_url_fetcher).write_pdf()

    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "raw.pdf"
        out = Path(tmp) / "pdfa.pdf"
        src.write_bytes(raw_pdf)
        subprocess.run(
            [
                "gs",
                "-dPDFA=3",
                "-dPDFACompatibilityPolicy=1",
                "-sColorConversionStrategy=RGB",
                "-sDEVICE=pdfwrite",
                "-dNOPAUSE",
                "-dBATCH",
                f"-sOutputFile={out}",
                str(src),
            ],
            check=True,
            capture_output=True,
        )
        return out.read_bytes()


def render_pdfa3b(payload: dict) -> bytes:
    """Render the base PDF/A-3b using the engine selected by FACTURX_BASE_ENGINE."""
    engine = os.getenv("FACTURX_BASE_ENGINE", "weasyprint").strip().lower()
    if engine == "ghostscript":
        return render_pdfa3b_ghostscript(payload)
    return render_pdfa3b_weasyprint(payload)
