"""Embed the CII XML into the base PDF/A-3b to produce a Factur-X file.

Thin wrapper over the `factur-x` library (Akretion). The library writes the
Factur-X XMP metadata, sets the `/AFRelationship`, and copies the base PDF's
`/OutputIntents` + `/ID` so the result stays PDF/A-3b. It does NOT convert a
non-PDF/A input to PDF/A — that is the base render's job (`app.render`).

Locked decisions (03-CONTEXT): profile EN16931 (Comfort), AFRelationship must be
`Alternative` (the lib defaults to `Data`), flavor `factur-x`.
"""

from __future__ import annotations


def embed_facturx(base_pdfa: bytes, cii_xml: bytes) -> bytes:
    """Embed `cii_xml` into `base_pdfa` and return the Factur-X PDF/A-3b bytes.

    `check_xsd=True` and `check_schematron=True` make the library raise on a CII
    that violates the Factur-X XSD or the EN16931 business rules before producing
    a file — a structural gate ahead of veraPDF.
    """
    from facturx import generate_from_binary  # lazy: heavy import, container-only

    return generate_from_binary(
        base_pdfa,
        cii_xml,
        flavor="factur-x",
        level="en16931",
        afrelationship="Alternative",
        check_xsd=True,
        check_schematron=True,
    )
