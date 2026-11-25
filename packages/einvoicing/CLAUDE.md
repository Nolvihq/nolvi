# @kessel/einvoicing

## Purpose

Transmission of issued invoices to a Plateforme Agréée (PA): the neutral `PaPort`
boundary and its DI token, a scriptable fake adapter for development and tests, and the
pure function that derives a coarse transmission status from the events the PA reports.
The real SUPER PDP adapter is added by plan 06-07. Nx tags: `type:domain`, `scope:einvoicing`.

## Allowed dependencies

- `@kessel/shared` only (and its own name). No `@kessel/db`, no other domain package.
- Runtime library: `zod`.
- The package never reads the database. Persistence (outbox, SQL claim, events) lives in
  `apps/api/src/einvoicing`; data the package needs is passed in.

## Entry points

`src/index.ts` exports:

- `PaPort`, `PA_PORT` (DI token), the neutral types (`PaEvent`, `PaSubmitResult`, `PaConnectionTestResult`,
  `PaFetchResult`, `PaEventPage`, `LifecycleCode`) and `boundPaReason`.
- `applyEvent`, `applyEvents`, `isTerminalTransmissionStatus`, `TransmissionCoarseStatus`.
- `FakePaAdapter`, `FakePaScript`, `FAKE_LOST_RESPONSE`, `fakeLifecycleEvents`.

## Org isolation notes

None needed inside the package: it has no data access. Isolation is the caller's job
(`apps/api/src/einvoicing` resolves the org and its credentials before calling the port).

## How to test

```bash
pnpm exec vitest run --root packages/einvoicing
```

Specs are pure and fast: no database, no network. No live call to a PA in automated tests.

## Gotchas

- No PA vocabulary outside its adapter: no `fr:`, `api:` or `ppf:` code, no `http_ko` field in the port
  or in the derived status. Lifecycle codes are the neutral DGFiP codes `"200"` to `"213"`; translating a
  provider code into one belongs to the adapter.
- Never log credentials, tokens or PA payloads, and never put them in an error message. The package has no logger.
- `applyEvent` is monotone and never throws: a terminal status (`REJECTED`, `REFUSED`, `FAILED`, `NOT_APPLICABLE`)
  never changes, `DEPOSITED` never goes back to `SUBMITTED`, an unknown code changes nothing.
- A PA reason text is third-party data: bound it with `boundPaReason` before it is stored or shown.
- `TransmissionCoarseStatus` mirrors `InvoiceTransmissionStatus` in `@kessel/shared`: keep both unions identical.
- The fake adapter is the only place that builds `fr:` or `api:` raw codes (`fakeLifecycleEvents`), because it
  imitates an adapter. Real adapters never export them.
- Fake adapter scripts: `submitResults` are consumed in order, then `ACCEPTED`; `FAKE_LOST_RESPONSE` makes `submit`
  throw after the PA "accepted" the file (recover with `findSubmitted`); a `connection` of
  `{ ok: false, code: "INVALID_CREDENTIALS" }` makes every call answer `AUTH_FAILED`.
