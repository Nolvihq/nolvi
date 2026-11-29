# @kessel/db

## Purpose

The only place Prisma and Kysely are instantiated. Owns the schema, the migrations, the
tenant-scoped client `forOrg(orgId)`, and the Kysely query builder `db`.
Nx tags: `type:db`, `scope:db`. Lives at `packages/shared/db`.

## Allowed dependencies

- `@kessel/shared` only.
- Runtime libraries: `@prisma/client`, `@prisma/adapter-pg`, `kysely`, `pg`, `decimal.js`.

## Entry points

`src/index.ts` exports `forOrg`, `basePrisma`, `db`, `closeDb`, the `DB` and `Prisma` types,
`DbNull`, and `OrgScopedCreate`. Importing the package requires `DATABASE_URL`; it throws at load otherwise.

## Org isolation notes

- `forOrg(orgId)` (`src/tenant-client.ts`) injects `orgId` in every operation on a model of
  `SCOPED_MODELS`, and throws on an operation it does not handle instead of letting it through.
- A new model with an `orgId` column must be added to `SCOPED_MODELS`. A model without one
  (`QuoteLine`, `InvoiceLine`, `Task`, `DealActivity`, ...) must not be: it is reached through its parent.
- `basePrisma` is exported for the few reviewed files listed in `tests/module-contract.spec.ts`; all of
  `packages/shared/db/src/` is on that list. It is unscoped: every `where` needs an explicit `orgId`.
- Each scoped model has an isolation spec (`*-isolation.spec.ts`) proving that org B cannot reach org A.

## How to test

```bash
pnpm exec vitest run --root packages/shared/db
```

Integration specs on a real PostgreSQL (Testcontainers, `prisma migrate deploy` on start, 30 to 60
seconds). Purge the containers afterwards (see `MODULES.md`).

## Gotchas

- Migrations live in `prisma/migrations/` and are applied with `prisma migrate deploy` only.
  `prisma db push` is forbidden (`apps/api/src/no-db-push.spec.ts`). Never edit a migration that has shipped.
- After a schema change run `pnpm --filter @kessel/db exec prisma generate`; it needs a `DATABASE_URL`
  but does not connect.
- The Prisma client is confined here: other packages use `forOrg`, `db` and the exported types, never `@prisma/client` directly.
