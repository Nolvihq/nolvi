# Factur-X service on its own

Nolvi turns every issued invoice into a Factur-X file with a small Python service. That service also runs on its
own, without the rest of Nolvi. You send it invoice data as JSON over HTTP and get back a PDF/A-3b with the
EN 16931 XML embedded. Any language that can send an HTTP request can use it.

This page covers running the published image, the request format, and the answers to expect. The service code is
in [`services/facturx`](../services/facturx), under AGPL-3.0 like the rest of Nolvi outside `ee/`.

## What it does

- Builds the CII XML at the EN 16931 profile, and checks it against the XSD and the EN 16931 schematron before
  any file is written. An invoice that breaks a rule never comes back as a PDF.
- Renders a readable invoice in French or English and embeds the XML as `factur-x.xml`. The result is a PDF/A-3b,
  and CI checks the output with veraPDF.
- Fills the fields of the French e-invoicing reform when you send them: SIREN and SIRET, routing address,
  operation category (goods, services or mixed), delivery address, VAT on debits.
- Handles invoices and credit notes in EUR, with three VAT regimes: `NORMAL`, `FRANCHISE` (VAT exemption for small
  businesses) and `INTRACOM` (intra-EU reverse charge).

It does not compute amounts. Totals, VAT per rate and line totals come from your side, as two-decimal strings.
The service only checks that they agree with each other. It also does not send invoices anywhere: under the French
reform, an invoice to a business client goes through an approved platform, and that step is yours.

## Run it

The image is public on GitHub Container Registry. Use the tag of a release:

```bash
docker run -d --name facturx -p 127.0.0.1:8000:8000 ghcr.io/nolvihq/nolvi-facturx:1.4.0
curl http://127.0.0.1:8000/health
# {"status":"ok"}
```

The service has no authentication. Keep it on `127.0.0.1` or on a private network that only your application can
reach, as the Nolvi `docker-compose.yml` does. Do not publish its port on a public address.

The interactive API reference (Swagger UI) is at `http://127.0.0.1:8000/docs`, and the JSON Schema of the request
body is in `http://127.0.0.1:8000/openapi.json`.

## Generate a file

`POST /facturx/generate` with a JSON body. A `200` answer is the PDF itself (`application/pdf`).

```bash
curl -o INV-2027-001.pdf \
  -H "Content-Type: application/json" \
  --data-binary @invoice.json \
  http://127.0.0.1:8000/facturx/generate
```

A minimal `invoice.json`, standard VAT at 20 %:

```json
{
  "locale": "en",
  "invoiceNumber": "INV-2027-001",
  "issuedAt": "2027-01-15",
  "dueDate": "2027-02-14",
  "docType": "INVOICE",
  "currency": "EUR",
  "seller": {
    "name": "Example Studio",
    "vatNumber": "FR00123456789",
    "country": "FR",
    "legalStreet": "1 rue Exemple",
    "legalPostalCode": "75001",
    "legalCity": "Paris",
    "legalCountry": "FR"
  },
  "buyer": {
    "name": "Example Client",
    "country": "FR",
    "street": "2 avenue Exemple",
    "postalCode": "69001",
    "city": "Lyon"
  },
  "lines": [
    { "description": "Website design", "quantity": "2", "unitPrice": "400.00", "vatRate": 20, "lineTotal": "800.00" }
  ],
  "vatSnapshot": {
    "ht": "800.00",
    "ttc": "960.00",
    "regime": "NORMAL",
    "tva": [{ "rate": 20, "base": "800.00", "amount": "160.00" }]
  },
  "htTotal": "800.00",
  "vatTotal": "160.00",
  "ttcTotal": "960.00"
}
```

For a business under the VAT exemption (`FRANCHISE`), send no VAT group, a VAT rate of 0 on the lines, the legal
mention printed on the invoice, and a SIREN for the seller:

```json
{
  "seller": { "name": "Example Studio", "siren": "123456789", "country": "FR", "legalCountry": "FR" },
  "lines": [
    { "description": "Website design", "quantity": "2", "unitPrice": "400.00", "vatRate": 0, "lineTotal": "800.00" }
  ],
  "vatSnapshot": {
    "ht": "800.00",
    "ttc": "800.00",
    "regime": "FRANCHISE",
    "legalMention": "TVA non applicable, art. 293 B du CGI",
    "tva": []
  },
  "htTotal": "800.00",
  "vatTotal": "0.00",
  "ttcTotal": "800.00"
}
```

The other fields are the same as in the first example.

## Request format

The JSON Schema served at `/openapi.json` is the reference. The rules that matter most:

| Field | Rule |
|-------|------|
| Money (`htTotal`, `lineTotal`, `base`, `amount`, ...) | A string with exactly two decimals, such as `"800.00"`. A minus sign is allowed on credit notes. Never a JSON number. |
| `quantity`, `unitPrice` | A decimal string, any precision. |
| `vatRate`, `rate` | A number between 0 and 100 (a percentage, not money). |
| `issuedAt`, `dueDate` | `YYYY-MM-DD`, a full ISO datetime, or `YYYYMMDD`. |
| `invoiceNumber` | 1 to 35 characters among letters, digits and `+ - _ /`. No spaces. |
| `docType` | `INVOICE` or `CREDIT_NOTE`. |
| `currency` | `EUR` only. |
| `locale` | `fr` (default) or `en`. Changes the readable PDF only, not the XML. |
| `seller` | Needs a SIREN (9 digits) or a VAT number. `siret` is 14 digits. |
| Totals | `htTotal` and `ttcTotal` must equal `vatSnapshot.ht` and `vatSnapshot.ttc`, and the VAT bases must add up to the total excluding VAT. |

The body is limited to 1 MiB by default (`FACTURX_MAX_BODY_BYTES`). See the
[service README](../services/facturx/README.md#configuration) for the other settings.

## Answers

| Status | When | Body |
|--------|------|------|
| `200` | The file was built. | The PDF bytes. |
| `413` | The body is over the size limit. | `{"detail": "Payload too large"}` |
| `422` | The JSON does not match the schema, or the service's own checks fail (totals that disagree, a missing buyer, a seller without SIREN or VAT number). | `{"detail": ...}` naming the field or the rule. |
| `500` | The XML fails the XSD or the EN 16931 schematron, or rendering fails. | `{"detail": "Factur-X generation failed"}`. The failed rules are in the service logs. |

An example `422`, with totals that do not match the VAT snapshot:

```json
{"detail":[{"type":"value_error","loc":[],"msg":"Value error, htTotal/ttcTotal must equal vatSnapshot.ht/ttc"}]}
```

The `422` answers for schema errors name the field path and the rule, not the values you sent.

## Resources

The container uses about 400 MiB of memory once it has served a few requests. A one-page invoice took under a
second in our tests. The container runs one worker; start several containers behind a load balancer for
more throughput.
