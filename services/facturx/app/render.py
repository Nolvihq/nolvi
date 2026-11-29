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


_EN_MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)


def _fr_date(yyyymmdd: str | None) -> str:
    """Display a CII format-102 date (YYYYMMDD) as DD/MM/YYYY."""
    if not yyyymmdd:
        return ""
    return f"{yyyymmdd[6:8]}/{yyyymmdd[4:6]}/{yyyymmdd[0:4]}"


def _en_date(yyyymmdd: str | None) -> str:
    """Display a CII format-102 date (YYYYMMDD) as `25 November 2026` (UI-SPEC, no comma, en-GB order)."""
    if not yyyymmdd:
        return ""
    return f"{int(yyyymmdd[6:8])} {_EN_MONTHS[int(yyyymmdd[4:6]) - 1]} {yyyymmdd[0:4]}"


def _doc_date(yyyymmdd: str | None, locale: str = "fr") -> str:
    """Format a CII date for the document language."""
    return _en_date(yyyymmdd) if locale == "en" else _fr_date(yyyymmdd)


_SIREN_LENGTH = 9
_SIRET_LENGTH = 14


def _legal_id(value: str | None) -> str:
    """Group a SIREN as 3-3-3 and a SIRET as 3-3-3-5; anything else is shown as is."""
    if not value or not value.isdigit():
        return value or ""
    if len(value) == _SIREN_LENGTH:
        return f"{value[0:3]} {value[3:6]} {value[6:9]}"
    if len(value) == _SIRET_LENGTH:
        return f"{value[0:3]} {value[3:6]} {value[6:9]} {value[9:14]}"
    return value


# Visible labels of the PDF, per document language (D-23). The French strings are the historical ones, unchanged.
# The shared wording (operation category, VAT on debits, deposit labels) is the same literal as the constants of
# packages/shared/src/contracts/invoicing.ts, FR and EN (alignment checked by facturx-contract.spec.ts): one literal per line.
# The English texts are courtesy renderings pending an accountant's review (UI-SPEC A-10). The XML never reads this table.
_LABELS: dict[str, dict[str, object]] = {
    "fr": {
        "operation_category": {
            "SERVICES": "Prestation de services",
            "GOODS": "Livraison de biens",
            "MIXED": "Livraison de biens et prestation de services",
        },
        "vat_on_debits": "Option pour le paiement de la taxe d'après les débits.",
        "late_penalties": "En cas de retard de paiement, pénalités au taux de trois fois le taux d'intérêt légal.",
        "recovery_indemnity": "Indemnité forfaitaire pour frais de recouvrement en cas de retard de paiement : 40 €.",
        "no_discount": "Pas d'escompte pour paiement anticipé.",
        "deposit_invoice_title": "Facture d'acompte",
        "deposit_paid_on": "Acompte versé le",
        "deposit_net_due": "Net à payer",
        "deposit_references": "Factures d'acompte",
        "deposit_gap_suffix": "arrondi du HT et de la TVA.",
        "invoice_title": "Facture",
        "credit_note_title": "Avoir",
        "issued_on": "Date d'émission :",
        "due_on": "Échéance :",
        "commitment_number": "Numéro d'engagement :",
        "service_code": "Code service :",
        "currency": "Devise :",
        "operation_nature": "Nature de l'opération :",
        "references_separator": " :",
        "prior_dated": "du",
        "seller": "Vendeur",
        "buyer": "Acheteur",
        "delivery_address": "Adresse de livraison",
        "vat_number": "TVA",
        "description": "Description",
        "quantity": "Qté",
        "unit_price": "PU HT",
        "line_vat_rate": "TVA %",
        "line_total": "Total HT",
        "vat_rate": "Taux TVA",
        "vat_base": "Base HT",
        "vat_amount": "Montant TVA",
        "total_ht": "Total HT",
        "total_vat": "TVA",
        "total_ttc": "Total TTC",
        "deposit_gap_note": "Écart de {gap} {currency} entre le TTC de la facture et le montant encaissé ({collected} {currency}) : {suffix}",
    },
    "en": {
        "operation_category": {
            "SERVICES": "Provision of services",
            "GOODS": "Supply of goods",
            "MIXED": "Supply of goods and provision of services",
        },
        "vat_on_debits": "Option for payment of VAT on debits.",
        "late_penalties": "In case of late payment, penalties at three times the legal interest rate.",
        "recovery_indemnity": "Flat-rate indemnity for recovery costs in case of late payment: €40.",
        "no_discount": "No discount for early payment.",
        # Chosen from vatSnapshot.regime, never a translation of the stored French mention; article citations stay French.
        "regime_mention": {
            "FRANCHISE": "VAT exempt under article 293B CGI",
            "INTRACOM": "Reverse charge: VAT due by recipient",
        },
        "deposit_invoice_title": "Deposit invoice",
        "deposit_paid_on": "Deposit paid on",
        "deposit_net_due": "Net payable",
        "deposit_references": "Deposit invoices",
        "deposit_gap_suffix": "rounding of the total excl. VAT and of VAT.",
        "invoice_title": "Invoice",
        "credit_note_title": "Credit note",
        "issued_on": "Issue date:",
        "due_on": "Due date:",
        "commitment_number": "Commitment number:",
        "service_code": "Service code:",
        "currency": "Currency:",
        "operation_nature": "Operation category:",
        "references_separator": ":",
        "prior_dated": "dated",
        "seller": "Seller",
        "buyer": "Buyer",
        "delivery_address": "Delivery address",
        "vat_number": "VAT",
        "description": "Description",
        "quantity": "Qty",
        "unit_price": "Unit price excl. VAT",
        "line_vat_rate": "VAT %",
        "line_total": "Total excl. VAT",
        "vat_rate": "VAT rate",
        "vat_base": "Base excl. VAT",
        "vat_amount": "VAT amount",
        "total_ht": "Total excl. VAT",
        "total_vat": "VAT",
        "total_ttc": "Total incl. VAT",
        "deposit_gap_note": "Difference of {gap} {currency} between the invoice total incl. VAT and the amount collected ({collected} {currency}): {suffix}",
    },
}

_jinja.filters["fr_date"] = _fr_date
_jinja.filters["doc_date"] = _doc_date
_jinja.filters["legal_id"] = _legal_id
_jinja.globals["LABELS"] = _LABELS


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
    return template.render(**{"locale": "fr", **payload})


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
