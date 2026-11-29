# @kessel/shared

## Purpose

Contracts and pure helpers shared by the API and the front ends: DTOs and input shapes
(`src/contracts/*`), money and VAT helpers, deposit and budget computations, instance
configuration, the MCP contract (scopes, error codes), `VALIDATED_MODELS`, and
`sanitizeUntrustedText`. Nx tags: `type:shared`, `scope:shared`.

## Allowed dependencies

None. `@kessel/shared` imports no other `@kessel/*` package. It stays framework-free: no
NestJS, no React, no Prisma, no Node built-ins in anything a front end imports.
It is not a pnpm package (no `package.json`): the alias is in `tsconfig.base.json`, and
packages that import it declare the alias in their own `vitest.config.ts`.

## Entry points

`src/index.ts` re-exports everything: the contracts (`crm`, `proposals`, `projects`, `invoicing`,
`timetrack`, `timer`, `time-grid`, `profitability`, `legal-identity`, `ai`, `outcomes`, `account`,
`instance-config`, `mcp`, `validated-models`), the money helpers (`toCents`), `computeVatTotals`,
`buildBudgetSnapshot`, branding, the deposit helpers, the Tiptap extension list and
`sanitizeUntrustedText`.

## Org isolation notes

None: pure code, no data access. A DTO never accepts a server-controlled field from a client
(`orgId`, snapshot prices, protected status).

## How to test

```bash
pnpm exec vitest run --root packages/shared/src
```

Pure unit specs, no database. (`packages/shared/db` is a separate package with its own tests.)

## Gotchas

- Money is a `string` in DTOs; helpers use `decimal.js`, never floating point.
- Changing a contract here changes the API and the web app together: update both in the same change.
- `VALIDATED_MODELS` entries need evidence; a spec in `packages/ai` verifies them.
