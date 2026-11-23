# @kessel/payments

## Purpose

Payments domain: deposit payment links, invoice pay links, the public payment page, the
Stripe webhook (idempotent), and the Stripe client provider. Nx tags: none today (the
package has no `project.json`); the module-contract test still applies the domain import
rule to it.

## Allowed dependencies

- `@kessel/db` and `@kessel/shared` only. `@kessel/proposals` never imports this package.
- Runtime libraries: `@nestjs/common`, `decimal.js`, `stripe`.

## Entry points

`src/index.ts` exports `PaymentService`, `PAYMENT_LINK_TTL_DAYS`, the `STRIPE_CLIENT` token,
`generatePaymentToken`, `hashPaymentToken`, `derivePaymentToken`, `isPayablePaymentIntent`,
`stripeProvider` and the related types (`StripeLike`, `PaymentWriter`, ...).

## Org isolation notes

The public payment link is resolved by the hash of its token, before any org is known, and
the Stripe webhook deduplicates events in a table without an org. These paths use
`basePrisma` (reviewed in `tests/module-contract.spec.ts`), with an explicit `orgId` on every
write. `@kessel/db` is loaded lazily with `import()` because it reads `DATABASE_URL` when it
loads. Only the hash of a payment token is stored.

## How to test

```bash
pnpm exec vitest run --root packages/payments
```

Unit specs with a stubbed Stripe client (`StripeLike`) and a dummy `DATABASE_URL` set by the
config: no database, no network. API-level payment specs:
`pnpm exec vitest run --root apps/api src/payments`.

## Gotchas

- Keep the idempotence check on the Stripe event id: never process the same event twice.
- Secrets (`STRIPE_SECRET_KEY`, the payment link secret) come from the environment and are never logged.
- Keep `@kessel/db` behind the lazy `import()`; a static import breaks specs that do not set `DATABASE_URL`.
