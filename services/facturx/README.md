# Nolvi Factur-X microservice

Python 3.13 / FastAPI microservice that turns **precomputed** invoice data
(from the NestJS side — totals already rounded, never recomputed here) into a
**Factur-X** file: a `PDF/A-3b` document with an embedded `EN16931` CII XML
(`/AFRelationship = Alternative`).

To run it without the rest of Nolvi, see [Factur-X service on its own](../../docs/facturx-api.md).

It lives **outside** the pnpm/Nx workspace (`services/facturx/`) and is managed
by [`uv`](https://docs.astral.sh/uv/).

## Pipeline (FX-01)

```
payload -> WeasyPrint (base PDF/A-3b) -> factur-x embed (CII + XMP) -> veraPDF -f 3b
```

- Base PDF/A-3b: **WeasyPrint 69** (`pdf_variant="pdf/a-3b"`), no attachments.
- Embed: **factur-x 7** `generate_from_binary(level="en16931", afrelationship="Alternative")`.
- Validation: the EN16931 schematron runs **in-process** with saxonche (`app/schematron.py`,
  the XSLT shipped in the factur-x package, no network), then `verapdf -f 3b` as a real
  subprocess gate. The library's own schematron check stays off: since factur-x 6 it needs
  an external Saxon server and skips the rules silently without one.
- Fallback (OQ-1): if WeasyPrint fails veraPDF, `FACTURX_BASE_ENGINE=ghostscript`
  routes the base through `gs -dPDFA=3`.

## Host development

```bash
uv sync --frozen          # resolves against uv.lock (fetches managed CPython 3.13)
uv run pytest -x          # fast tests (health + payload); conformance auto-skips (no veraPDF on host)
```

WeasyPrint's native libraries (pango/cairo) and `veraPDF`/`ghostscript`/`java`
do **not** run on the host — they live in the Docker image. The conformance
test (`tests/test_pdfa_conformance.py`) skips itself when `verapdf` is absent
from `PATH`, so host runs stay green.

## Conformance gate (container)

The real PDF/A-3b proof runs inside the image (inherently > 30 s — expected):

```bash
docker build -t nolvi-facturx:spike services/facturx
docker run --rm nolvi-facturx:spike uv run pytest tests/test_pdfa_conformance.py -x
```

## Service

```bash
uv run uvicorn app.main:app --port 8000
# GET  /health            -> {"status": "ok"}
# POST /facturx/generate  -> Factur-X PDF/A-3b bytes (422 invalid payload, 500 on render failure)
```

The service is best-effort: NestJS calls it **after** the legal issuance commit,
never gating its own boot on it (FX-03).

## Configuration

The following environment variables configure the Factur-X service and its NestJS client:

| Variable | Read by | Default | Effect |
|---|---|---|---|
| `FACTURX_MAX_BODY_BYTES` | Factur-X service | `1048576` (1 MiB) | Maximum request body size in bytes. Requests exceeding this limit return HTTP 413. The value is parsed as an integer at import time, so a non-integer value prevents the service from starting. |
| `FACTURX_BASE_ENGINE` | Factur-X service | `weasyprint` | Base PDF/A-3b rendering engine. Set to `ghostscript` to use Ghostscript. Any other value falls back to WeasyPrint. |
| `FACTURX_URL` | NestJS client | None | URL of the Factur-X service. If unset, generation is skipped and the invoice receives `facturxStatus=FAILED`. |
| `FACTURX_TIMEOUT_MS` | NestJS client | `10000` | Request timeout in milliseconds. Invalid or non-positive values fall back to the default of 10000 ms. |

## Failure reasons and remediation (FAILED)

### HT rounding rule (since the CR-01 fix)

For a `NORMAL` regime invoice, `ht` is the sum of the per-rate bases, each rounded
`ROUND_HALF_UP` to 2 decimals, and `ttc = ht + sum(VAT)`. So `sum(base) == ht` by construction
(BT-109 == sum of BT-116) and EN16931 rule BR-CO-10 holds. `FRANCHISE` and `INTRACOM` are unchanged.
Quotes (`grandTotal`) use the same rule, so "Total HT" and "Total" agree on the quote, its PDF,
the public page and the Stripe deposit.

### `facturxStatus` and `facturxError`

The invoice API (`InvoiceDto` on issue / regenerate / PATCH / reminder, and the items of
`GET /api/invoices`) exposes two fields:

- `facturxStatus`: `PENDING`, `FAILED` or `DONE`.
- `facturxError`: human-readable reason of the last failure, `null` when `DONE` or never attempted.
  It is written server-side only and cleared on success.

Three reason families, all fixed strings or a local message (never the raw HTTP body of this
service, never payload data, truncated to 500 characters):

| Family | `facturxError` |
|--------|----------------|
| Payload refused locally (e.g. BR-CO-10: HT differs from the sum of the VAT bases) | `Payload Factur-X refusé : <message>` |
| Service unavailable, refused, timeout or non-PDF answer | `Service Factur-X indisponible ou génération refusée (détail dans les journaux de l'API)` (details in the API logs only) |
| PDF storage or status update failed | `Stockage du PDF Factur-X ou mise à jour du statut impossible` |

A failed regeneration never degrades an invoice that is already `DONE`.

### Regeneration

`POST /api/invoices/:id/facturx/regenerate` (owner only) replays the **frozen** snapshot. It fixes
transient causes only (service down, timeout, storage). It never recomputes an issued invoice.

### Invoices issued before the CR-01 fix

An invoice issued before the fix, with several VAT rates and fractional cents (for example
`0.25 x 33.33` at 20 % and at 5.5 %: HT frozen at 16.67 while the bases sum to 16.66), keeps
`FAILED` forever with a `BR-CO-10` reason. The legal snapshot is never rewritten and there is no
detection script.

Correction path:

1. Issue a credit note: `POST /api/invoices/:id/credit-note`.
2. Issue a new invoice from the same lines. Its Factur-X is generated under the new rule.

Caveat: the credit note recomputes VAT on the negated lines with the current rule. For such an
invoice it credits -16.66 HT / -18.79 TTC against an original of 16.67 / 18.80, so a 0.01 EUR
residual remains on the original. Its accounting treatment is a decision for the owner and their
accountant.
