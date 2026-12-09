# @nolvi/edition

## Purpose

The extension point the free edition exposes to the proprietary `ee/` directory, and the offline check of the license
key that gates it: the `EeEntry` and `EeHost` contract, `verifyLicenseKey` (compact JWS, EdDSA) and the table of public
keys by `kid`. Nx tags: `type:domain`, `scope:edition`.

## Allowed dependencies

- None from `@nolvi/*`.
- Runtime: `node:crypto` only. A type-only import of `@nestjs/common` (`DynamicModule`) is allowed in the contract.
- The package never reads the environment, the file system or the network. The caller passes the key, the public
  keys and the clock.

## Entry points

`src/index.ts` exports `verifyLicenseKey`, `LicenseCheck`, `LicenseRejectReason`, `VerifiedLicense`,
`MAX_LICENSE_KEY_LENGTH`, `LICENSE_CLOCK_SKEW_MS` and `LICENSE_ALG`.

## Org isolation notes

None needed: no data access.

## How to test

```bash
pnpm exec vitest run --root packages/edition
```

Available from plan 02.3-03. Until then `tests/ee-load.spec.ts` proves the check and the loading path in a plain Node
process.

## Gotchas

- Never log the key, one of its segments or a decoded segment. Log a reason code, the `kid`, the customer and the expiry.
- `alg` is pinned to `EdDSA` and never chosen from the header.
- No private key in the repository, for tests either: specs generate an ephemeral Ed25519 pair and inject the public key.
- The production table of public keys is empty until the owner provides a public key: no key validates in production.
- A DI token shared with `ee.js` must be built with `Symbol.for`: `ee.js` is a separate bundle and a plain `Symbol()` is
  not the same token on both sides.
- No `package.json`, on purpose: like `packages/portal` and `packages/shared`, the package is reached through the
  `tsconfig.base.json` path alone, so the lockfile does not change.
