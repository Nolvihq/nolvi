# @kessel/projects

## Purpose

Projects domain: project and task reads, status changes, hourly rate, and the budget snapshot
shown with a project. Nx tags: `type:domain`, `scope:projects`.

## Allowed dependencies

- `@kessel/shared` (project contracts, `buildBudgetSnapshot`), `@kessel/db` (`forOrg`, `db`, `basePrisma`).
- Runtime libraries: `@nestjs/common`, `decimal.js`.
- No other domain package. The budget snapshot helper lives in `@kessel/shared` to break the
  former cycle between projects and proposals.

## Entry points

`src/index.ts` exports `ProjectsService` and the `PROJECTS_MODULE` marker.

## Org isolation notes

Projects are a scoped model (`forOrg`). `Task` has no `orgId` column (scoped through its
`Project`): `projects.service.ts` checks ownership through the project first, then writes
the task with `basePrisma` (reviewed in `tests/module-contract.spec.ts`).

## How to test

The package has a `vitest.config.ts` but no spec of its own, so `--root packages/projects`
reports "No test files found". Behaviour is covered by the API specs:

```bash
pnpm exec vitest run --root apps/api src/projects src/profitability --maxWorkers=3
```

They start a real PostgreSQL (Testcontainers). Purge the containers afterwards (see `MODULES.md`).

## Gotchas

- The budget is frozen at signature time (JSONB snapshot). Never recompute it from live prices.
- Money crosses boundaries as `string`; compute with `decimal.js`.
