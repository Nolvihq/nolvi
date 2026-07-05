# Kessel Factur-X microservice

Python 3.12 / FastAPI microservice that turns **precomputed** invoice data
(from the NestJS side — totals already rounded, never recomputed here) into a
**Factur-X** file: a `PDF/A-3b` document with an embedded `EN16931` CII XML
(`/AFRelationship = Alternative`).

It lives **outside** the pnpm/Nx workspace (`services/facturx/`) and is managed
by [`uv`](https://docs.astral.sh/uv/).

## Pipeline (FX-01)

```
payload -> WeasyPrint (base PDF/A-3b) -> factur-x embed (CII + XMP) -> veraPDF -f 3b
```

- Base PDF/A-3b: **WeasyPrint 69** (`pdf_variant="pdf/a-3b"`), no attachments.
- Embed: **factur-x 5.1** `generate_from_binary(level="en16931", afrelationship="Alternative")`.
- Validation: `check_schematron=True` (saxonche) **in-process** + `verapdf -f 3b`
  as a real subprocess gate.
- Fallback (OQ-1): if WeasyPrint fails veraPDF, `FACTURX_BASE_ENGINE=ghostscript`
  routes the base through `gs -dPDFA=3`.

## Host development

```bash
uv sync --frozen          # resolves against uv.lock (fetches managed CPython 3.12)
uv run pytest -x          # fast tests (health + payload); conformance auto-skips (no veraPDF on host)
```

WeasyPrint's native libraries (pango/cairo) and `veraPDF`/`ghostscript`/`java`
do **not** run on the host — they live in the Docker image. The conformance
test (`tests/test_pdfa_conformance.py`) skips itself when `verapdf` is absent
from `PATH`, so host runs stay green.

## Conformance gate (container)

The real PDF/A-3b proof runs inside the image (inherently > 30 s — expected):

```bash
docker build -t kessel-facturx:spike services/facturx
docker run --rm kessel-facturx:spike uv run pytest tests/test_pdfa_conformance.py -x
```

## Service

```bash
uv run uvicorn app.main:app --port 8000
# GET  /health            -> {"status": "ok"}
# POST /facturx/generate  -> 501 (implemented in Plan 03-05)
```

The service is best-effort: NestJS calls it **after** the legal issuance commit,
never gating its own boot on it (FX-03).
