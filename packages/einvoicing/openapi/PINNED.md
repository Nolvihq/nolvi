# Pinned PA specifications (SUPER PDP)

The real SUPER PDP adapter is written only against these files (decision D-02). They are byte for byte copies of
documents served by the PA itself. `openapi-pin.spec.ts` compares the sha256 of each file with the table below
and fails when one byte changes.

| File | Source URL | Version (`info.version`) | Fetched | sha256 |
|------|-----------|--------------------------|---------|--------|
| `superpdp.json` | https://api.superpdp.tech/openapi/superpdp.json | `1.41.0.beta` (OpenAPI 3.0.4, release note dated 2026-11-18) | 2026-11-25 | `ac23547021c539c0c0c1e755cdb11c009a2c655896dde6bd552f94cb1935fe3a` |
| `xp-z12-013-flow-1.3.0.json` | https://api.superpdp.tech/openapi/xp-z12-013-flow-1.3.0.json | `1.3.0` (AFNOR Flow Service) | 2026-11-25 | `0dd90dce1874b8ba07facfa382cdc0e55f5d0a01aaec5fd18ef8799430041ed9` |
| `xp-z12-013-directory-1.3.0.json` | https://api.superpdp.tech/openapi/xp-z12-013-directory-1.3.0.json | `1.3.0` (AFNOR Directory) | 2026-11-25 | `e7f7abb388ba59ace9dc21ed34cca83af5fbb660e52b47ecb528a3dbc6dc86ee` |

## Caveats

- `superpdp.json` has an UNVERSIONED URL: its content changes with each PA release (1.41.0.beta was already the
  41st beta release in 12 months). The sha256 protects this copy against accidental edits. It does not protect
  against the PA changing its API.
- The two `xp-z12-013-*` files are SUPER PDP's copies of the AFNOR OpenAPI, not the AFNOR originals. The adapter does
  not use them (see `COVERAGE` notes in `packages/einvoicing/CLAUDE.md`); they are pinned for a possible second
  adapter (EINV-12).
- Redistribution terms of these specifications were not found. Re-check them before any public release of the repository.

## Generated types

`src/superpdp/generated/superpdp.ts` is generated from `superpdp.json` with `openapi-typescript@7.13.0`
(root devDependency) and committed. It is never edited by hand and never generated at build time.
`openapi-pin.spec.ts` regenerates it in memory and fails on any difference.

## Re-pinning procedure

Never done by an automated run (no automated test may reach the PA).

1. Download the three files again by hand, outside any test run.
2. `diff` them against the copies in this folder and read the change (new or removed fields, status codes, error shapes).
3. Replace the files, update the sha256 values and the `Fetched` dates in the table above.
4. Regenerate the types:
   `pnpm exec openapi-typescript packages/einvoicing/openapi/superpdp.json -o packages/einvoicing/src/superpdp/generated/superpdp.ts`
   and put back the header comment of the previous file (command, source sha256).
5. Update the source sha256 in the header, then run `pnpm exec vitest run --root packages/einvoicing` and
   `pnpm exec tsc -p packages/einvoicing/tsconfig.json --noEmit`. Fix the adapter where a typed body no longer compiles.
