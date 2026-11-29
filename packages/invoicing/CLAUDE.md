# @kessel/invoicing

## Purpose

Invoicing engine: draft creation and editing, legal numbering, issuing (DRAFT to ISSUED),
credit notes, invoice PDF, and the Factur-X payload sent to the Python microservice.
Nx tags: `type:domain`, `scope:invoicing`.

## Allowed dependencies

- `@kessel/shared` (contracts, VAT helpers), `@kessel/db` (`forOrg`, `basePrisma`,
  `Prisma` types), `@kessel/proposals` (the one `type:domain-api` package: `escapeHtml`,
  `renderVatBlock`, `PdfService`, `StorageService`).
- Runtime libraries: `@nestjs/common`, `decimal.js`.
- Never another domain package.

## Entry points

`src/index.ts` exports `InvoicingService`, `assertDraft`, `InvoiceIssueService`,
`CreditNoteService`, `formatInvoiceNumber`, `allocateNextNumber`, `renderInvoiceHtml`,
`InvoicePdfService`, `FacturxClientService`, `toFacturxPayload` and related types, plus the
`INVOICING_MODULE` marker.

## Org isolation notes

Draft work uses `forOrg`. Issuing and credit notes use `basePrisma` inside one transaction,
because the gapless number is allocated with raw SQL and a row lock; both files are on the
reviewed list in `tests/module-contract.spec.ts`. Inside those transactions every `where`
and `data` carries an explicit `orgId`: the client is not scoped. `InvoiceLine` has no
`orgId` column (scoped through `Invoice`).

## How to test

```bash
pnpm exec vitest run --root packages/invoicing
```

Integration specs on a real PostgreSQL (Testcontainers, first start 30 to 60 seconds). Purge the
containers afterwards (see `MODULES.md`). API-level invoice specs:
`pnpm exec vitest run --root apps/api src/invoices`.

## Gotchas

- An issued invoice is immutable. The only legal correction is a credit note (series AV, its
  own counter) that points to the original.
- Totals are computed once, in the API (this package and `@kessel/shared`); the Factur-X
  service renders precomputed values and must not recompute them.
- Money crosses boundaries as `string`; compute with `decimal.js`.
- Factur-X is best effort: `FacturxClientService` returns null instead of throwing, so a
  service outage does not fail issuing.
