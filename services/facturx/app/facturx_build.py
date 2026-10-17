"""Build the final Factur-X PDF/A-3b from a validated `InvoicePayload`.

Pipeline: EN16931 CII (`app.cii`) -> base PDF/A-3b (`app.render`) -> embed
(`app.embed`). The embed step runs both the XSD and the EN16931 schematron, so a
CII that violates a business rule raises instead of producing a non-conformant
file (FX-01).
"""

from __future__ import annotations

from app.cii import build_cii_xml
from app.embed import embed_facturx
from app.models import InvoicePayload
from app.render import render_pdfa3b


class InvalidInvoiceError(ValueError):
    """The payload is well-formed JSON but cannot yield a valid EN16931 invoice (HTTP 422)."""


def build_facturx(payload: InvoicePayload) -> bytes:
    """Return the Factur-X PDF bytes for `payload`.

    Raises `InvalidInvoiceError` when the CII mapping rejects the payload
    (e.g. no buyer, BR-07). Rendering / conformance failures propagate as-is.
    """
    try:
        cii_xml = build_cii_xml(payload)
    except ValueError as exc:
        raise InvalidInvoiceError(str(exc)) from exc
    base_pdfa = render_pdfa3b(payload.model_dump())
    return embed_facturx(base_pdfa, cii_xml)
