# @nolvi/banking

## Purpose

Bank reconciliation. Readers for bank statements extract the incoming credits: CAMT.053 (versions .02 and .08, with or
without a namespace prefix), OFX 1.x (SGML) and 2.x (XML), and CSV with the columns recognized through an alias
dictionary (no mapping screen). Helpers normalize amounts, dates and labels, and compute the dedup fingerprint. The
matcher pairs a credit with an open invoice (safe, to review, or unmatched). The persistence service stores statements
and credits per organization. Nx tags: `type:domain`, `scope:banking`.

## Allowed dependencies

- `@nolvi/shared` (banking contract in `packages/shared/src/contracts/banking.ts`, money helpers) and Node built-ins.
- `@nolvi/db` (`forOrg`) only in the persistence service, never in the pure readers, matcher and helpers.
- Runtime libraries: `@nestjs/common`, `papaparse` (already pinned in `packages/crm` and `apps/api`, same specifier).
- No other domain package. Open invoices are passed in by the API as plain data, this package never imports invoicing.

## Entry points

`src/index.ts` is the only public entry point:

- `parseStatement(buffer)`: decodes the bytes (UTF-8 or windows-1252), detects the format from the content (never the
  file name) and routes to the reader. Throws `BankParseError` with a code and a line, never text from the file.
- `fingerprintCredits(credits)`: adds the per-organization dedup fingerprint to each credit.
- `matchCredits(credits, invoices)`: pure decision table, safe / review / unmatched, with duplicate-claim downgrade.
- `BankingService` (`src/banking.service.ts`): `recordImport`, `listMatchableCredits(orgId, importId?)` (every open
  credit of the org when `importId` is omitted), `applyMatches`, `getTransaction`, `listTransactions`,
  `statementUpTo` (freshness). The confirmation itself (credit set to CONFIRMED) runs inside the invoice payment transaction, in
  `apps/api/src/banking/banking-reconcile.service.ts`.

## Org isolation notes

`BankStatementImport` and `BankTransaction` are scoped models (`SCOPED_MODELS` in
`packages/shared/db/src/tenant-client.ts`): every query on them goes through `forOrg(orgId)` with an explicit
`orgId`, never the raw client. The unique index is `(orgId, fingerprint)`, so the same credit imported by two
organizations never collides, and the same credit imported twice by one organization is stored once.

## How to test

```bash
pnpm exec vitest run --root packages/banking
pnpm exec vitest run --root apps/api src/banking --maxWorkers=3
pnpm exec tsc -p packages/banking/tsconfig.json --noEmit
pnpm exec eslint packages/banking/src
```

The package specs are pure (no database): they import the readers by relative path (`./amount`, not
`@nolvi/banking`) and never import `@nolvi/db`, which throws when `DATABASE_URL` is unset. The API specs run the real
endpoint on a real PostgreSQL (Testcontainers, Docker required): purge the containers afterwards (see `MODULES.md`).
The fixtures live in `src/__fixtures__/`; the API specs read them from there and never copy them.

## Gotchas

- Never log a label, a payer name, an account identifier or any file content. Parse errors carry a code, a line
  number and at most an element name, never text copied from the file.
- The raw file is never stored. Only the extracted credits and the masked account label are persisted.
- Amounts are integer cents (`toCents` from `@nolvi/shared`), never floats.
- Dates are `YYYY-MM-DD` strings parsed by explicit patterns, never by the built-in JavaScript date-string
  parsers (they depend on locale and timezone).
- The XML reader rejects any DOCTYPE or ENTITY declaration on purpose (XXE and entity expansion): do not relax it.
- The CSV bank profiles in `src/csv-aliases.ts` were checked against export samples published in open source projects
  (BNP, Crédit Agricole, Qonto, Revolut: headers frozen in `src/csv-public-formats.spec.ts`), not yet against an
  export from a real Nolvi user. To support another bank, add its aliases there and a fixture in `src/__fixtures__/`,
  never a code path.
- Every API import re-matches all the open credits of the organization (UNMATCHED and SUGGESTED), so a transfer
  imported before its invoice finds it later, and a proposal for an invoice paid meanwhile falls back to UNMATCHED.
  Confirmed and ignored credits are never touched: updates are conditional on the open statuses.
- Statement freshness (`statementUpTo`, also computed in SQL in `apps/api/src/invoices/invoices-read.service.ts`) is the
  minimum, over the accounts that have an import, of each account's latest `periodTo`, so an up-to-date account never
  hides a stale one. Accounts are told apart by the masked `accountLabel`; every CSV import has no label and shares one
  group. The same account read from two formats can carry two labels: the older one then keeps the freshness back,
  which errs on the side of the warning.
- A CSV without a currency column (or with a value that is not a 3-letter code) is tagged `EUR` silently (`readCurrency`
  in `src/csv.ts`). A USD export without that column becomes EUR credits and can be proposed against EUR invoices of the
  same figure. Known and left as is: the owner confirms every proposal, and the one-click batch only takes numbered SAFE
  matches. If this changes, add a `currencyDefaulted` flag to the import result and show it in the summary.
- In the CSV profiles, the credit and debit aliases are exact (`credit`, `credits`, `creditamount`, `montantcredit`,
  `crediteuros`, and the debit equivalents), never prefixes: a prefix would read `Creditor Name` or `Credit Card` as the
  amount column. A header such as `Crédit (EUR)` normalizes to `crediteur` and is not recognized: add it to the
  dictionary with a fixture when a real export needs it. `montant*` and `amount*` stay prefixes.
- A reference-based fingerprint covers reference, account, value day, amount and currency, plus an occurrence index
  within one file: banks do reuse references (constant `FITID`, restarted counters), so the reference alone must never
  decide that two credits are the same.
