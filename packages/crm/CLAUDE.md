# @kessel/crm

## Purpose

CRM domain: contacts, client organizations, deals and their activity feed, CSV import of
contacts. Nx tags: `type:domain`, `scope:crm`.

## Allowed dependencies

- `@kessel/shared` (contracts such as `DealStatus`), `@kessel/db` (`forOrg`).
- Runtime libraries: `@nestjs/common`, `papaparse`.
- No other domain package.

## Entry points

`src/index.ts` exports `CrmService` (an `@Injectable()` consumed by the controllers in
`apps/api/src/contacts`, `deals`, `crm`, `client-orgs` and `v1`) and the `CRM_MODULE` marker.

## Org isolation notes

- Contacts, deals and client organizations are scoped models: use `forOrg(orgId)`.
- `DealActivity` has no `orgId` column (scoped through its `Deal`). `crm.service.ts` reaches
  it with `basePrisma`, which is on the reviewed list in `tests/module-contract.spec.ts`.
  Every such access first checks that the deal belongs to the org, and every `where` carries
  an explicit `orgId`.

## How to test

This package has no `vitest.config.ts`, so it is outside the root vitest workspace and
`--root packages/crm` does not work today. Its behaviour is covered through the API specs:

```bash
pnpm exec vitest run --root apps/api src/contacts src/deals src/crm src/client-orgs --maxWorkers=3
```

They start a real PostgreSQL (Testcontainers). Purge the containers afterwards (see `MODULES.md`).

## Gotchas

- `src/crm.cross-import.spec.ts` is a marker spec for the module boundary; the real
  enforcement is the ESLint rule `@nx/enforce-module-boundaries` and `tests/module-contract.spec.ts`.
- A cross-org negative test is mandatory for each new endpoint that reads or writes CRM data.
