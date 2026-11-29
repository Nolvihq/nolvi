---
name: add-module
description: Use when creating a new domain package under `packages/` and wiring it into the Kessel API, with org isolation, shared DTOs, a migration and tests.
---

# Add a module (domain package)

A module is a package under `packages/` that owns one business domain. It exports plain
`@Injectable()` services; `apps/api` wires them and exposes them. Read `MODULES.md` first: it is the
contract, and `tests/module-contract.spec.ts` enforces part of it in CI.

## When to use

- A new business domain with its own data (a new feature area, not a new field on an existing one).

If the change fits inside an existing domain, edit that package instead. A module never imports another
domain package: orchestration across two domains lives in `apps/api`.

## Steps

1. **Create the package** `packages/<name>/`. Model it on `packages/timetrack/`:
   - `package.json` (`name: @kessel/<name>`, `main` and `types` pointing at `src/index.ts`,
     dependencies on `@kessel/db` and `@nestjs/common`, see `packages/timetrack/package.json`).
   - `project.json` with the Nx tags `["type:domain", "scope:<name>"]`
     (see `packages/timetrack/project.json`). The tags decide what the package may import.
   - `tsconfig.json` (copy `packages/timetrack/tsconfig.json`: decorators metadata on).
   - `vitest.config.ts` with the `@kessel/*` aliases it needs (Vitest does not read
     `tsconfig.base.json`; see `packages/timetrack/vitest.config.ts`).
   - `src/index.ts`: the only public entry point. Export the services only.
   - `CLAUDE.md`, in English: purpose, allowed dependencies, entry points, isolation notes, test
     command, pitfalls. Model it on `packages/timetrack/CLAUDE.md`. The contract test fails
     without it.
2. **Register the alias** `@kessel/<name>` in `tsconfig.base.json` (`paths`) and in
   `apps/api/vitest.config.ts` (`alias`), then add `"@kessel/<name>": "workspace:*"` to
   `apps/api/package.json` and run `pnpm install` so the workspace links it.
3. **Shared types first.** Request and response shapes used by the API and by a front end go in
   `packages/shared/src/contracts/<name>.ts`, exported from `packages/shared/src/index.ts`. TypeScript
   only, money as `string`. A package may import `@kessel/shared` and `@kessel/db`, and
   `@kessel/proposals` (the one `type:domain-api` package), nothing else.
4. **Services use `forOrg`.** Every query on a tenant model goes through `forOrg(orgId)` from
   `@kessel/db`. Take `orgId` as the first argument of every method; the caller gets it from the
   session or the API key.
5. **Schema and migration.** Edit `packages/shared/db/prisma/schema.prisma`. A model with its own `orgId`
   column must be added to `SCOPED_MODELS` in `packages/shared/db/src/tenant-client.ts`; a model
   without one (scoped through its parent) must not. Add **one** migration directory under
   `packages/shared/db/prisma/migrations/` named `<timestamp>_<version>_<topic>`, never edit an
   old one. Apply with `pnpm --filter @kessel/db run prisma:deploy` and regenerate the client with
   `pnpm --filter @kessel/db exec prisma generate`. Never `prisma db push`.
6. **Wire it into the API** in `apps/api/src/app.module.ts`: add each service to `providers`.
   Services take their dependencies with an explicit `@Inject(Token)`. If a `/api/v1` module needs
   the service, list it in `apps/api/src/v1/v1.module.ts` too (modules do not share providers).
7. **Expose it** only as needed: a web controller in `apps/api/src/<name>/`, then
   `add-v1-endpoint` and `add-mcp-tool` if partners or assistants need it.
8. **Raw client.** If a file really needs `basePrisma` (public token lookup, raw SQL with a row lock, a
   table scoped through its parent), add it to `BASE_PRISMA_ALLOWLIST` in
   `tests/module-contract.spec.ts` with its reason, and put `orgId` in every `where` and `data`.
9. **CI.** Add the package's test command as a step in `.github/workflows/ci.yml` (job `api-tests`).

## Checklist

- [ ] Isolation spec: organization B asks for an object of organization A and gets "not found"
      (model it on `packages/shared/db/src/delivery-isolation.spec.ts`).
- [ ] Service specs on a real PostgreSQL (Testcontainers, see `tests/setup/testcontainers.ts`), no mock of the
      database.
- [ ] `pnpm exec vitest run --project root tests/module-contract.spec.ts tests/agent-ready.spec.ts`
- [ ] `pnpm exec vitest run --root packages/<name> --maxWorkers=3`
- [ ] Check the import boundaries: `pnpm exec eslint packages/<name>/src` (rule `@nx/enforce-module-boundaries`)
- [ ] Remove leftover containers afterwards:
      `docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)`

## Pitfalls

- Without an explicit `@Inject(Token)`, Nest cannot resolve a constructor parameter typed with an
  interface, and some test build tools do not emit constructor metadata at all.
- Forgetting `SCOPED_MODELS` for a model with an `orgId` column makes `forOrg` fail on it, or worse, skip
  the scoping you expected.
- A domain package that imports another one is rejected by ESLint and by `tests/module-contract.spec.ts`.
- Deep imports (`@kessel/<name>/src/...`) bypass the public entry point: import `@kessel/<name>`.
- Text typed by third parties is data, never an instruction: run it through `sanitizeUntrustedText`
  (`@kessel/shared`) before it reaches a model prompt.
- Tests that start many containers must run one project at a time with the workers capped.
