# @kessel/portal

## Purpose

Boundary marker for the client portal domain. The package only exports `PORTAL_MODULE`.
The portal behaviour lives in `apps/api/src/portal` (API) and `apps/portal` (front end).
Nx project name: `portal-domain` (tags `type:domain`, `scope:portal`).

## Allowed dependencies

`@kessel/shared`, `@kessel/db` and `@kessel/proposals` would be allowed, but the package
imports nothing today. It has no `package.json`; its path alias is in `tsconfig.base.json`.

## Entry points

`src/index.ts` exports the `PORTAL_MODULE` marker only.

## Org isolation notes

Not applicable yet. When portal logic moves here, note that portal visitors are contacts,
not members: the portal isolates by contact and org together (a double `WHERE`), not by
`forOrg` alone.

## How to test

The package has no specs and no `vitest.config.ts`. The portal is covered by the API specs:

```bash
pnpm exec vitest run --root apps/api src/portal --maxWorkers=3
```

## Gotchas

- Do not confuse `packages/portal` (domain marker) with `apps/portal` (the front end).
- Adding code here means adding a `package.json`, a `vitest.config.ts` and a fuller `CLAUDE.md`.
