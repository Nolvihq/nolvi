# @kessel/einvoicing

## Purpose

Transmission of issued invoices to a Plateforme Agréée (PA): the neutral `PaPort`
boundary and its DI token, a scriptable fake adapter for development and tests, and the
pure function that derives a coarse transmission status from the events the PA reports.
The real SUPER PDP adapter lives in `src/superpdp/` (see the SUPER PDP section below). Nx tags: `type:domain`, `scope:einvoicing`.

## Allowed dependencies

- `@kessel/shared` only (and its own name). No `@kessel/db`, no other domain package.
- Runtime library: `zod`.
- The package never reads the database. Persistence (outbox, SQL claim, events) lives in
  `apps/api/src/einvoicing`; data the package needs is passed in.

## Entry points

`src/index.ts` exports:

- `PaPort`, `PA_PORT` (DI token), the neutral types (`PaEvent`, `PaSubmitResult`, `PaConnectionTestResult`,
  `PaFetchResult`, `PaEventPage`, `PaCollectionInput`, `PaCollectionResult`, `PaCapabilities`, `LifecycleCode`) and
  `boundPaReason`.
- `applyEvent`, `applyEvents`, `isTerminalTransmissionStatus`, `TransmissionCoarseStatus`.
- `FakePaAdapter`, `FakePaScript`, `FAKE_LOST_RESPONSE`, `fakeLifecycleEvents`.
- `SuperPdpAdapter`, `SUPER_PDP_BASE_URL`, `toPaEvent` (real adapter and its event translation).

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
  imitates an adapter. Production adapters never export them.
- Fake adapter scripts: `submitResults` are consumed in order, then `ACCEPTED`; `FAKE_LOST_RESPONSE` makes `submit`
  throw after the PA "accepted" the file (recover with `findSubmitted`); a `connection` of
  `{ ok: false, code: "INVALID_CREDENTIALS" }` makes every call answer `AUTH_FAILED`.

## Real adapter (SUPER PDP)

`src/superpdp/superpdp.adapter.ts` implements `PaPort` against the SUPER PDP JSON API (`/v1.beta`) with an injected
native `fetch`. It is written only against the pinned spec; nothing else describes the PA.

- Pinned spec: `openapi/PINNED.md` lists URL, version, fetch date and sha256 of `superpdp.json` and of the two AFNOR
  XP Z12-013 copies. `src/openapi-pin.spec.ts` fails if one byte changes. The re-pin procedure (manual download, diff,
  new hashes, regenerate types, run specs) is in that file. The PA spec is unversioned and drifts (41 beta releases in
  12 months): the hash protects the copy, not the PA.
- Generated types: `src/superpdp/generated/superpdp.ts` comes from `openapi-typescript@7.13.0` (root devDependency)
  and is committed. Never edit it by hand and never generate it at build time: run the command recorded in its header,
  and `openapi-pin.spec.ts` fails on any drift. Specs type their fake PA bodies with `components["schemas"][...]`.
- What is integrated: the OAuth2 `client_credentials` token, `CompaniesMe`, `InvoicesCreate` (raw PDF,
  `external_id`, `processing_rule=B2B`), `InvoicesList` (recovery by `external_id`) and `InvoiceEventsList`
  (cursor, `invoice_id` filter), and `sendCollection` (below). What is deliberately not (see the coverage decision in the
  Phase 6 `COVERAGE.md`): pre-validation and directory lookup (EINV-06, Phase 7), mandates and the authorization-code grant (EINV-13, v2), e-reporting (deferred), download (deprecated), and the AFNOR
  Flow and Directory surface (EINV-12, v2). The PA has no webhook: events are read by polling.
- `sendCollection` pushes the "Encaissee" lifecycle status (212) for a deposited invoice, one amount per VAT rate
  (`PaCollectionInput`). The port is neutral: the adapter alone builds the `fr:212` payload. The API cron
  `einvoice-collection` (`apps/api/src/einvoicing/collection-dispatch.service.ts`) is the only caller. It claims queued
  notices, persists `sendStartedAt` before the call and, since the PA has no idempotency key, adopts an existing 212
  (`listInvoiceEvents`) before any re-POST. Results: `ACCEPTED`, `REFUSED` (never retried), `AUTH_FAILED`, `RETRYABLE`.
- `capabilities.b2g` tells whether the PA can route to Chorus Pro. It is `false` for SUPER PDP, so a B2G invoice is not
  sent as B2B; the fake adapter defaults to `false` and `setCapabilities` changes it in specs.
- Error classification uses the HTTP status and the `code` of `http_ko` only. The PA `message` is never read, logged,
  returned or stored. A synchronous 4xx other than 401/403/408/429 is `REFUSED` (never "Rejetee"); 401 is retried once
  with a fresh token, then `AUTH_FAILED`; 403 is `AUTH_FAILED` at once; 408, 429, 5xx, network error and the 30 s
  timeout are `RETRYABLE`. An unreadable 2xx body is `RETRYABLE` with `MALFORMED`, never `REFUSED`.
- `findSubmitted` returns `null` only when the search really passed `notBefore` (or ran out of older pages).
  After 10 pages without reaching it, it answers `RETRYABLE` / `LOOKUP_INCOMPLETE`: `null` authorises a new send.
- Tokens live in memory only, keyed by `clientId` with a digest of the secret (a changed secret never reuses a token),
  lifetime from `expires_in` (25 minutes when absent) minus one minute. Never persisted, never logged.
- The base URL is the constant `SUPER_PDP_BASE_URL`. There is no configuration field for it: sandbox and production
  share the host and the API key decides (`company.env`). Redirects are never followed.
- No automated test may reach the PA. Specs replace `fetch`; the fake throws on any unexpected URL.
