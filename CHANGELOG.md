# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

### Changed
- The project is renamed from Kessel to Nolvi: repository `assinscreedFC/nolvi`, workspace packages `@nolvi/*`,
  release images `ghcr.io/assinscreedfc/nolvi-*`, variables `NOLVI_*`, webhook headers `X-Nolvi-*` and MCP
  scopes `nolvi:read` and `nolvi:write`. The old names are not accepted any more: see `UPGRADE.md`, section
  "Renamed from Kessel to Nolvi".
- The dashboard image builds on Node 22 with a pinned nginx, and accepts the Stripe publishable key as a build
  argument (`VITE_STRIPE_PUBLISHABLE_KEY`).
- The compose files have a `portal` service and configurable Caddy ports.
- The README describes the shipped features and the current status.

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

[Unreleased]: https://github.com/assinscreedFC/nolvi/compare/v1.3...HEAD
[1.3.0]: https://github.com/assinscreedFC/nolvi/compare/v1.2...v1.3
[1.2.0]: https://github.com/assinscreedFC/nolvi/compare/v1.1...v1.2
[1.1.0]: https://github.com/assinscreedFC/nolvi/compare/v1.0...v1.1
[1.0.0]: https://github.com/assinscreedFC/nolvi/releases/tag/v1.0
