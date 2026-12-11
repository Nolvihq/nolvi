# @nolvi/proposals

## Purpose

Proposals and pricing: proposal and quote-line rules, VAT totals, PDF generation, electronic
signature, public delivery by token, outcome recording, object storage (two drivers: S3/MinIO and local
disk). It is the one domain
package that other domain packages may import (tag `type:domain-api`).
Nx tags: `type:domain`, `type:domain-api`, `scope:proposals`.

## Allowed dependencies

- `@nolvi/shared`, `@nolvi/db`. Never another domain package. Other domain packages may import
  this one through its public entry only (`invoicing` does, for HTML and PDF helpers).
- Runtime libraries: `@nestjs/common`, `decimal.js`, `puppeteer`, `pdf-lib`, `@signpdf/*`,
  `node-forge`, `minio`, `@tiptap/*`.

## Entry points

`src/index.ts` exports `ProposalsService`, `PdfService`, `SigningService`, `StorageService`,
`DeliveryService`, `OutcomeService`, the money helpers (`lineTotal`, `grandTotal`, `ttcTotal`),
`buildOutcomeContext`, the token helpers (`generateShareToken`, `hashToken`), the PDF template
helpers (`escapeHtml`, `renderVatBlock`, `wrapTemplate`) and the `PROPOSALS_MODULE` marker.

## Org isolation notes

`ProposalsService` uses `forOrg`. `QuoteLine`, `ProposalEvent`, `Signature` and `ProposalOutcome` have
no `orgId` column: reach them through a scoped `Proposal`. `delivery.service.ts` uses
`basePrisma` for the public, token-gated paths (the org is not known before the read) and for
the signature transaction; it is on the reviewed list in `tests/module-contract.spec.ts`.
Share tokens are stored as hashes; the clear token never reaches the database or a log.

## How to test

```bash
pnpm exec vitest run --root packages/proposals
```

Unit specs, no database. Integration specs for proposals run in the API:
`pnpm exec vitest run --root apps/api src/proposals --maxWorkers=3` (real PostgreSQL; purge the
containers afterwards).

## Gotchas

- Every content write (`updateDraftContent`, `writeDraft`, `deleteProposal`) applies only while the status is
  `DRAFT`; a sent or signed proposal is immutable. Keep that condition in the write itself. `reopenProposal` turns a
  sent proposal back into a draft and cancels its public link.
- `signProposal` reads the content once and refuses a `contentHash` that differs from the displayed one.
- PDF rendering needs Chrome (`PUPPETEER_EXECUTABLE_PATH` in CI).
- `@nolvi/invoicing` reuses `escapeHtml` and `renderVatBlock`: changing their output changes invoice PDFs.
- `StorageService` stays the DI token. `STORAGE_DRIVER` (`s3` default, or `local`) picks the driver; the disk driver
  confines every key under `STORAGE_LOCAL_DIR` and `presignedGetObject` returns `null` in local mode.
  The disk driver refuses writes (`InsufficientStorageError`, HTTP 507 in the API) when free space would fall under
  `STORAGE_LOCAL_MIN_FREE_BYTES` (1 GiB default), reads with `O_NOFOLLOW`, and portal file names are sanitized in the key.
