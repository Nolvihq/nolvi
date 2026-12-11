# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.5.0] - 2026-12-11

Bank reconciliation, single sign-on with OpenID Connect, refunds on credit notes, and a public API for integrations.

### Added
- Bank reconciliation. The owner imports a bank statement (CAMT.053, OFX 1.x or 2.x, or CSV) on the new **Bank** page,
  and Nolvi matches the incoming transfers with issued invoices. Sure matches come pre-checked, and marking an invoice
  paid asks for a confirmation that names the invoice and the amount. The invoice page and the reminder dialogs say up
  to which date the statement covers, so a client who already paid is not chased. The MCP tools `get_invoice` and
  `list_invoices` return the bank status (a date and two flags, never the payer). The migration adds two tables.
- An `ee/` directory, under the Nolvi Enterprise License instead of the AGPL-3.0. It holds no paid feature yet. The
  free edition is unchanged and needs no key. The optional variable `NOLVI_LICENSE_KEY` can stay empty, and a refused
  or expired key only logs a warning: see [UPGRADE.md](UPGRADE.md#enterprise-edition-directory-ee). The README has
  an AGPL FAQ.
- Single sign-on with a generic OpenID Connect provider. The owner sets one provider per organization in **Settings >
  Single sign-on**, members of the organization sign in with **Sign in with SSO**, and password sign-in stays
  available. Accounts can optionally be created on first sign-in, as viewer or member. The self-hosting guide covers
  Authentik and Authelia and the new `BETTER_AUTH_TRUSTED_ORIGINS` passthrough. Nolvi requires the `email_verified`
  claim of the ID token to be true, unless the owner checks **Trust the identity provider's email**. The email domains
  of a provider must be proven by a DNS TXT record, from the settings page, before members can sign in: see
  [docs/self-hosting.md](docs/self-hosting.md#single-sign-on-oidc) and [UPGRADE.md](UPGRADE.md#single-sign-on-oidc).
- A rate limit on the dashboard routes: 600 requests per minute and per signed-in user, set with
  `DASHBOARD_RATE_LIMIT_PER_MIN`. Public routes, the client portal, `/api/v1` and MCP keep their own limits.
- Build provenance attestations for the release images and artefacts, checked with `gh attestation verify` (see
  [docs/self-hosting.md](docs/self-hosting.md)).
- Refunds on credit notes. Issuing a credit note on an invoice paid through Stripe refunds the collected amount to the
  original payment method, the status shows on the credit note, and invoices paid outside Stripe get a refund to do
  that the owner marks as done. Add the Stripe events `refund.updated`, `refund.failed`, `charge.dispute.created` and
  `charge.dispute.closed` to your webhook endpoint: see "Refunds on credit notes" in [UPGRADE.md](UPGRADE.md).
- `PATCH /api/v1/deals/{id}` changes the title, the amount and the status of a deal. Moving a deal to `LOST` records the
  lost outcome, as the web application does. The role of the user who created the key is checked on every request:
  a former member, a viewer or a key without a creator is refused. See [docs/api/README.md](docs/api/README.md).
- Contacts over the API: `GET /api/v1/contacts` searches the name and the email with pagination, and
  `GET /api/v1/contacts/{id}` reads one contact.
- Invoices over the API, read only: `GET /api/v1/invoices` and `GET /api/v1/invoices/{id}`, with the same fields as
  the MCP tools. A former member's key is refused.
- Time over the API: `GET /api/v1/time-entries` lists the entries of the user who created the key (up to 1000
  entries) and `POST /api/v1/time-entries` logs time as a draft entry. Responses never carry the hourly rate. Writes are
  refused for a viewer, a former member and a key created before keys were linked to users.
- Webhook deliveries carry `X-Nolvi-Signature-V2`, the HMAC-SHA256 of `<X-Nolvi-Timestamp>.<X-Nolvi-Event>.<body>`, so a
  receiver can reject a replayed or relabelled delivery. The timestamp is in milliseconds. `X-Nolvi-Signature` is unchanged, deprecated, and stays
  until at least v2.0. See "Verifying signatures" in [docs/api/README.md](docs/api/README.md).
- The OpenAPI 3.1 description of the public API, served without a key at `GET /api/v1/openapi.json` and kept in
  [docs/api/openapi.v1.json](docs/api/openapi.v1.json). A test fails when a route and the document disagree.
- A title on each of the 17 MCP tools, and a guide to connect Claude to your instance, with what remains before a
  listing in the Claude connector directory: [docs/integrations/claude-connector.md](docs/integrations/claude-connector.md).

### Changed
- API keys now follow the role of their creator on every `/api/v1` route, as the MCP server already did. A key whose
  creator left the organization is refused with 403 everywhere, including contacts, deals, projects, proposals and
  webhooks. A key created by a viewer can still read but can no longer create contacts, deals or proposals, nor manage
  webhooks. A key created before keys were linked to users can still read, but every write is refused, including
  `PATCH /api/v1/deals/{id}`: create a new key to write. See [docs/api/README.md](docs/api/README.md).
- The Factur-X service runs on Python 3.13 (`python:3.13-slim`) instead of 3.12. See "Python 3.13 for Factur-X" in
  [UPGRADE.md](UPGRADE.md).

### Fixed
- A proposal quote with lines flagged "to review" (prices outside the pricing grid) can no longer be sent: sending
  answers 409 until each flagged line is confirmed or corrected in the editor.
- In production, a terms of use or privacy text that still contains a to-be-completed marker is no longer served.
  A neutral notice replaces it and the API logs a warning.
- The README no longer says that the AI is calibrated on lost proposals (only won proposals are used), states that
  e-invoicing transmission is ready and tested but not connected to an approved platform in production, and has a
  FAQ.
- The CSV import file picker can be opened with the keyboard.
- `GET /api/public/signup-config` answers with `Cache-Control: no-store`.
- The French interface uses one spelling of "Email".

### Security
- Outgoing webhooks only reach `https` URLs that resolve to public addresses. A URL pointing to the instance, a private
  network or the cloud metadata service answers 400, the address is checked again when each delivery connects, and
  redirects are no longer followed. An instance that delivers to its own network sets
  `WEBHOOK_ALLOW_PRIVATE_TARGETS=true`. See "Outgoing webhooks: public https targets only" in [UPGRADE.md](UPGRADE.md).

## [1.4.0] - 2026-12-05

Nolvi can now run without Docker and without S3.

### Added
- Local disk storage. With `STORAGE_DRIVER=local` and `STORAGE_LOCAL_DIR`, the API keeps signed proposals, invoices,
  e-invoicing copies, exports and portal files on its own disk, so MinIO is no longer needed. The default is still
  `s3`: a compose instance needs no change. See "File storage" in [docs/self-hosting.md](docs/self-hosting.md).
- Prebuilt release artefacts for installs without Docker: the API (Debian 12, Node.js 24), the dashboard, the portal
  and the Factur-X service, as tarballs with a `SHA256SUMS` file. Every release carries them. See
  [docs/self-hosting.md](docs/self-hosting.md).

### Changed
- Outside tests, the client portal only accepts its session cookie, and its token algorithm is pinned to HS256.
- The MinIO image in the compose files moves to a newer digest.

### Fixed
- Screen readers now announce the loading states of the dashboard (#109, by kr-subh).

### Security
- `node-forge` 1.4.4 (GHSA-w73w-hhm4-q25p).
- Transitive dependencies with known advisories updated.
- `react-router` 7.18.7 in the dashboard and the portal (GHSA-mjj8-rxh9-q8f5, GHSA-8wpx-2pj4-ggvx). `axios` 1.21.1
  through a pnpm override, development tooling only: `nx` pins a vulnerable version (GHSA-r4gj-5m52-g5wh).

## [1.3.4] - 2026-12-03

Proposal lifecycle fixes.

### Changed
- Only a draft proposal can be edited or deleted. A sent proposal can be reopened as a draft from its editor: the link
  already given to the client stops working and the next send creates a new one.
- The signature request carries a fingerprint of the displayed content. A proposal page that was already open in a
  browser before the upgrade must be reloaded before signing.
- The public link of a signed proposal serves the stored signed PDF.

### Fixed
- The `proposal.signed` webhook is sent, and `project.created` carries the id of the proposal.
- Each signature attempt stores its PDF under its own key, so two simultaneous attempts cannot overwrite each other.

## [1.3.3] - 2026-12-01

Pre-launch release: wording fixes and load protection.

### Added
- `PDF_MAX_CONCURRENCY` (default 2) limits the PDFs rendered at the same time (proposals and invoices); the others
  wait their turn instead of exhausting the memory of the container.

- `DEMO_ACCOUNT_EMAIL` and `DEMO_ACCOUNT_PASSWORD` (empty by default) show a demo account box on the sign-in page of a
  public demo instance. Runtime setting, no rebuild: the release images stay generic.

### Changed
- The monthly quotas `QUOTA_AI_PER_MONTH` and `QUOTA_PDF_PER_MONTH` are documented as applying in closed mode too when
  set explicitly (an end-to-end test now covers it). Unset values keep their behaviour.
- `generate_proposal_draft` declares `openWorldHint: true` in the MCP tool annotations: it calls the AI provider of the
  organisation.

### Fixed
- The signature of a proposal is described as what it is: a simple electronic signature (eIDAS SES) sealed by the
  server, with the server clock. It is not a PAdES baseline signature and carries no qualified timestamp. The public
  proposal page, the README and the configuration templates no longer say "PAdES" or "time-stamped".

## [1.3.2] - 2026-11-30

Maintenance release: dependency upgrades and fixes. Read `UPGRADE.md` before upgrading: API keys created before
this version are refused.

### Changed
- NestJS 11 becomes 12, with its add-ons, and the other dependencies are brought up to date.
- Better Auth and `@better-auth/oauth-provider` 1.6.18 become 1.7.28. The database migration only adds tables and
  columns, existing accounts and already connected assistants keep working: see `UPGRADE.md`, section "Better Auth 1.7".
- API keys start with `nolvi_live_` instead of `ksl_live_`. Keys created before are refused: see `UPGRADE.md`,
  section "API key prefix".
- The API, web and portal images build and run on Node 24 (LTS) instead of Node 22, and CI runs on Node 24:
  see `UPGRADE.md`, section "Node 24 images".
- The Factur-X service uses factur-x 7. The EN16931 schematron still runs inside the service (saxonche), with no
  external Saxon server: factur-x 7 would otherwise skip the business rules silently.

### Fixed
- The client portal shows the agency's logo and colour right after sign-in, not only after a reload.
- The download button of a file in the client portal is a valid link.

### Security
- Anonymous dynamic registration of OAuth clients (MCP assistants) refuses the metadata that would make the server
  call a URL chosen by the client (`jwks_uri`, `backchannel_logout_uri` and related fields).

## [1.3.1] - 2026-11-29

Open-source readiness: the repository can be installed, contributed to and released by people who did not build
it. The product features are those of 1.3.0.

### Added
- A release workflow on `v*` tags that builds four release images (`nolvi-api`, `nolvi-web`, `nolvi-portal`,
  `nolvi-facturx`), starts them cold and runs the operator drill. Publishing to GitHub Container Registry and the
  draft GitHub release are closed by default and need the maintainer's explicit approval. The same checks run
  locally with `bash scripts/release-dry-run.sh`.
- A client portal image, served by Caddy on its own origin, and `docker-compose.release.yml` to run the whole
  stack from the release images.
- `scripts/init-env.mjs`, which writes `.env` with freshly generated secrets.
- A self-hosting guide, `docs/self-hosting.md`, from a blank machine to the first account, with backup, restore,
  update and uninstall steps checked by the release smoke.
- `pnpm dev:setup`, a single command that installs the development environment (dependencies, env files, local
  services with Mailpit, migrations and demo data).
- Community files: issue forms, a pull request template, `CODEOWNERS`, grouped Dependabot updates,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md`.
- A Contributor License Agreement (CLA) checked on every pull request.
- A licence audit of every npm and Python dependency and a generated `THIRD_PARTY_NOTICES` file.
- A secret scan of the full history with gitleaks, and a check that no private path was ever committed.
- `RELEASING.md`, the release process and the maintainer checklist.

### Removed
- The `redis` service and the `REDIS_URL` variable: no Nolvi code used Redis, and `redis:7` (Redis 7.4) is not
  under an open source licence. See `UPGRADE.md`, section "Redis service removed".

### Changed
- The project is renamed from Kessel to Nolvi: repository `nolvihq/nolvi`, workspace packages `@nolvi/*`,
  release images `ghcr.io/nolvihq/nolvi-*`, variables `NOLVI_*`, webhook headers `X-Nolvi-*` and MCP
  scopes `nolvi:read` and `nolvi:write`. The old names are not accepted any more: see `UPGRADE.md`, section
  "Renamed from Kessel to Nolvi".
- The dashboard image builds on Node 22 with a pinned nginx, and accepts the Stripe publishable key as a build
  argument (`VITE_STRIPE_PUBLISHABLE_KEY`).
- The compose files have a `portal` service and configurable Caddy ports.
- The README describes the shipped features and the current status.

### Fixed
- The period selector of the profitability page no longer loses a date typed right after another one, or a date
  followed by a tab change.
- A PostgreSQL connection closed by the server (restart, `57P01`) is logged and replaced instead of stopping the
  API process.

### Security
- In production, the API refuses to start while a secret still has an example value published in the repository.
  Existing instances must rotate those secrets before upgrading: see `UPGRADE.md`, section "Example secrets
  refused in production".

## [1.3.0] - 2026-11-29

Compliance & distribution: Nolvi runs in production for people who did not build it, follows the French
e-invoicing reform, and can be driven by an AI assistant. Real transmission through the approved platform and
the MCP connectors with hosted assistants are proven by tests, not yet by an end-to-end run with live accounts.

### Added
- Expiring payment links, signed with a dedicated secret that can be rotated.
- Transactional email over SMTP.
- Legal identity for the e-invoicing reform: organisation SIRET and the option for VAT on debits, client
  SIREN/SIRET, public-sector clients and their routing, operation category, and a blocking pre-issue
  checklist that never consumes an invoice number when it refuses. The Factur-X XML carries the new fields
  and is validated against EN 16931.
- Deposit invoices: a deposit paid through Stripe becomes a paid deposit invoice exactly once, and the final
  invoice deducts it per VAT rate without double counting.
- Protected signup (`SIGNUP_MODE`, installation code, ALTCHA captcha, per-IP rate limit), an onboarding
  assistant, and acceptance of the terms of service.
- GDPR: complete ZIP export of an organisation, organisation deletion, and the list of subprocessors.
- Monthly export of the issued invoices.
- Per-organisation AI settings and monthly quotas.
- MCP server at `/mcp` for AI assistants: read access and drafts only, never issuing, sending or signing.
  OAuth for connectors (dynamic client registration, PKCE, consent, revocation).
- Several AI providers behind `AI_PROVIDER`, with no default provider and no default model.
- Agent-ready repository: `MODULES.md`, a `CLAUDE.md` per package, skills and `AGENTS.md`.
- Transmission of issued invoices through an approved e-invoicing platform (SUPER PDP): owner connection,
  automatic transmission through an outbox written in the issuing transaction, lifecycle statuses, frozen
  transmitted file, the collected status (212) pushed to the platform, batch pre-validation, and a readiness
  board for 1 September 2027.
- Chorus Pro routing for public-sector (B2G) clients.
- The whole product is available in French and English.

### Changed
- Database migrations are versioned and applied with `prisma migrate deploy`; the API stops with exit code 2
  on a diverged schema instead of altering it (see `UPGRADE.md`).
- Factur-X conformance (veraPDF and schematron) is a blocking CI job.
- The legal year of invoice numbering follows the Europe/Paris time zone.
- Revenue and profitability now reflect every euro once with deposit invoices: a deposit
  invoice counts in the month it is issued, the final invoice counts its net amount, and a
  credit note on the final invoice leaves the deposit amount in the project.
- Collected revenue counts deposits in the month they were paid, including deposits paid
  before deposit invoices existed. On upgrade, collected revenue of past months increases
  once; the invoiced revenue of invoices already issued does not change (see `UPGRADE.md`).
- A paid deposit whose invoice is still a draft already counts as collected.
- Pending balance payments created automatically before this version are hidden and no
  longer counted in any aggregate.

### Security
- Payment links are signed with their own secret (`PAYMENT_LINK_SECRET`) instead of the session secret
  (fallback with a warning when it is unset), and older secrets stay accepted during a rotation.
- MCP tools and the public API never issue, send, sign, delete or transmit; they prepare drafts only.
- Defences against prompt injection on the AI and MCP paths, covered by deterministic tests.

## [1.2.0] — 2026-10-19

Time, invoicing & profitability: from a signed proposal to a legal invoice, with time
tracking, Factur-X output, and profitability reporting.

### Added
- Time tracking: manual time entries (billable or non-billable), an owner approval
  workflow, a real-time start/stop timer stored server-side, and a weekly timesheet grid.
- Per-project hourly rate, editable by the owner. Each time entry keeps the hourly and
  cost rate in force when it was created; zero-rate entries are backfilled when a rate is set.
- Invoices from a fixed project budget, from billable time (time & materials), or from
  free lines. Invoiced time entries are locked.
- Gap-free sequential invoice numbering, with a separate credit-note series.
- Invoice lifecycle: Draft → Issued → Paid.
- Credit notes (avoirs) that release their time entries for re-invoicing.
- VAT computed per rate group, following the organization's VAT regime.
- Deposits already paid are deducted from the budget invoice.
- Invoice PDF download.
- Stripe payment link, public invoice payment page and Stripe webhook; manual
  "paid by transfer" marking.
- Overdue invoice reminders.
- Seller and buyer legal identity (e.g. SIREN) with a checklist that must pass before issuance.
- Factur-X output: PDF/A-3b with an embedded EN 16931 CII XML, generated by the new
  Python service in `services/facturx`.
- Profitability per project (budget vs. real time cost vs. invoiced), monthly revenue
  (invoiced and collected), and team utilization.
- CSV exports of invoices and time entries for accountants.
- Community-health documentation: `SECURITY.md`, `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `CHANGELOG.md`.
- Public-ready `README.md` for the open-source release.

### Changed
- Invoice totals are computed once in the NestJS API (decimal.js). The Factur-X service
  only renders the precomputed values.
- The Factur-X service is best-effort: if it is unavailable, invoice issuance and API
  startup are not blocked.
- Repository made public; history cleaned to ship code only.

### Security
- Payment reconciliation re-checks pending payments under a lock to prevent double
  payment records.
- Manual payment marking is refused when a card payment has already been received or is
  in progress.
- Stripe error logs record only the error code, not the full error payload.
- Invoices cannot be sent without a seller legal identity (no implicit VAT rate fallback).

## [1.1.0] — 2026-06-16

Client portal + base loop: projects, deposits, a client portal, a public API with
outgoing webhooks, and CRM and settings extensions.

### Added
- Project module: a signed proposal becomes a project with a frozen budget snapshot,
  a task list, and status tracking.
- Stripe payments: deposit collected on signature (Payment Element) with verified webhooks.
- SEPA Direct Debit as a deposit option (mandate collection via SetupIntent).
- Client portal (separate app): magic-link sign-in, proposals, payments, project status,
  and file upload/download.
- Public API v1 authenticated by API keys, and outgoing webhooks signed with HMAC-SHA256.
- CRM: kanban pipeline, client organizations, and CSV import.
- VAT settings page and FR/EN interface localization for the dashboard and the portal.
- Per-organization branding (logo and brand colour) applied to the client portal.

## [1.0.0] — 2026-06-13

Initial milestone: the **AI proposal engine**. The full prospect → AI-generated
priced proposal → public link → PAdES e-sign → won/lost flywheel loop, implemented
and tested.

### Added
- Minimal CRM (contacts, deals, deal status, filterable list).
- Proposal & pricing editor (Tiptap, reusable templates, pricing grid, snapshotted
  priced quote).
- AI proposal generation (brief → priced quote via Claude, strict tool use,
  won/lost flywheel; degrades to 503 without an Anthropic key).
- Server-side PDF export (Puppeteer/Chromium).
- Public client link + e-sign (shareable proposal page, view tracking, PAdES
  signature via pdf-lib + PKCS#12).
- Flywheel data loop (won/lost outcomes recorded for AI calibration).
- Multi-tenant foundation (Better Auth organizations, row-level `orgId` scoping at
  the ORM, RBAC, cross-org negative tests).

[Unreleased]: https://github.com/nolvihq/nolvi/compare/v1.5.0...HEAD
[1.5.0]: https://github.com/nolvihq/nolvi/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/nolvihq/nolvi/compare/v1.3.4...v1.4.0
[1.3.4]: https://github.com/nolvihq/nolvi/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/nolvihq/nolvi/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/nolvihq/nolvi/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/nolvihq/nolvi/compare/v1.3...v1.3.1
[1.3.0]: https://github.com/nolvihq/nolvi/compare/v1.2...v1.3
[1.2.0]: https://github.com/nolvihq/nolvi/compare/v1.1...v1.2
[1.1.0]: https://github.com/nolvihq/nolvi/compare/v1.0...v1.1
[1.0.0]: https://github.com/nolvihq/nolvi/releases/tag/v1.0
