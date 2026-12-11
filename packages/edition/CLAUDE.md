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

`src/index.ts` exports:

- the contract: `isEeEntry`, `EeEntry`, `EeHost`, `EditionLogLevel` and `VerifiedLicense`;
- the check: `verifyLicenseKey`, `VerifyLicenseOptions`, `LicenseCheck` and `LicenseRejectReason`;
- the constants: `MAX_LICENSE_KEY_LENGTH`, `LICENSE_CLOCK_SKEW_MS`, `LICENSE_ALG` and `PRODUCTION_PUBLIC_KEYS`.

## Org isolation notes

None needed: no data access.

## How to test

```bash
pnpm exec vitest run --root packages/edition
```

The specs are pure (`node:crypto` only, ephemeral Ed25519 pairs). `tests/ee-load.spec.ts` proves the loading path in a
plain Node process, and `apps/api/src/test-helpers/license-token.ts` signs keys for the API specs.

## Gotchas

- Key format (compact JWS): header `{ alg: "EdDSA", kid, typ? }` without `crit`; payload
  `{ v: 1, iss: "nolvi", sub, iat, exp, features }` with times in seconds. The constants live in `license-key.ts`:
  `MAX_LICENSE_KEY_LENGTH`, `LICENSE_CLOCK_SKEW_MS`, `LICENSE_ALG`, `LICENSE_ISSUER`, `LICENSE_PAYLOAD_VERSION`,
  `ED25519_SIGNATURE_BYTES`, `LICENSE_KID_PATTERN`, `MAX_LICENSE_SUBJECT_LENGTH`, `MAX_LICENSE_FEATURES` and
  `LICENSE_FEATURE_PATTERN`. The key issuing tool must produce exactly this schema.
- Effective size limit: `MAX_LICENSE_KEY_LENGTH` is 8192 characters for the whole compact key. The largest key the
  schema allows (200 control characters in `sub`, 64 features of 64 characters, compact JSON) is about 7.6 KB, so every
  valid key fits. The limit assumes the issuing tool writes compact JSON: a pretty-printed payload can go over it and is
  refused as `too-long`.
- The expiry is checked once, at boot, when `EditionModule.registerAsync` runs. A key that expires while the API runs
  stays active until the next restart, and there is no revocation. A paid feature must not assume continuous
  enforcement; add a periodic re-check when the first one ships.
- Only the clock tolerance applies to the validity window: an expired key gives the free edition, with no grace period.
- The API resolver (`resolveEeModule`) logs reason codes and error names only, never a key, a segment or an error
  message, because a message can echo the key.
- Never log the key, one of its segments or a decoded segment. Log a reason code, the `kid`, the customer and the expiry.
- `alg` is pinned to `EdDSA` and never chosen from the header.
- No private key in the repository, for tests either: specs generate an ephemeral Ed25519 pair and inject the public key.
- Since 2026-12-10 the production table holds one entry (see `src/public-keys.ts`). Its private half lives outside the repository, in
  the owner's secret manager. Rotate by adding a new `kid`, signing new licenses with it, then removing the old one.
- A DI token shared with `ee.js` must be built with `Symbol.for`: `ee.js` is a separate bundle and a plain `Symbol()` is
  not the same token on both sides.
- No `package.json`, on purpose: like `packages/portal` and `packages/shared`, the package is reached through the
  `tsconfig.base.json` path alone, so the lockfile does not change.
