# @nolvi/banking

## Purpose

Bank reconciliation: readers for bank statements (CAMT.053, OFX, CSV) that extract incoming credits,
the helpers that normalize amounts, dates and labels, the dedup fingerprint, and (in later plans) the
matcher that pairs a credit with an open invoice. Nx tags: `type:domain`, `scope:banking`.

## Allowed dependencies

- `@nolvi/shared` (banking contract in `packages/shared/src/contracts/banking.ts`, money helpers) and Node built-ins.
- `@nolvi/db` (`forOrg`) only in the persistence service, never in the pure readers, matcher and helpers.
- Runtime libraries: `@nestjs/common`, `papaparse` (already pinned in `packages/crm` and `apps/api`, same specifier).
- No other domain package. Open invoices are passed in by the API as plain data, this package never imports invoicing.

## Entry points

`src/index.ts` exports the `BANKING_MODULE` marker. Later plans add the readers, the matcher and the service there.

## Org isolation notes

`BankStatementImport` and `BankTransaction` are scoped models (`SCOPED_MODELS` in
`packages/shared/db/src/tenant-client.ts`): every query on them goes through `forOrg(orgId)`. The unique
index is `(orgId, fingerprint)`, so the same credit imported by two organizations never collides.

## How to test

```bash
pnpm exec tsc -p packages/banking/tsconfig.json --noEmit
pnpm exec eslint packages/banking/src
```

Pure readers and helpers are tested by relative import (`./amount`, not `@nolvi/banking`) and never import
`@nolvi/db`: importing it throws when `DATABASE_URL` is unset. API-level specs are added with the endpoints.

## Gotchas

- Never log a label, a payer name, an account identifier or any file content. Parse errors carry a code, a line
  number and at most an element name, never text copied from the file.
- The raw file is never stored. Only the extracted credits and the masked account label are persisted.
- Amounts are integer cents (`toCents` from `@nolvi/shared`), never floats.
- Dates are `YYYY-MM-DD` strings parsed by explicit patterns, never by the built-in JavaScript date-string
  parsers (they depend on locale and timezone).
