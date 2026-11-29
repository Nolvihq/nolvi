<div align="center">

# Kessel

**The open-source OS for agencies and freelancers.** Self-hostable · AI-native · EU-sovereign.

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
![Monorepo: Nx](https://img.shields.io/badge/monorepo-Nx-143055)
![Backend: NestJS](https://img.shields.io/badge/backend-NestJS-e0234e)
![Frontend: React](https://img.shields.io/badge/frontend-React_19-61dafb)
![Database: Postgres](https://img.shields.io/badge/database-Postgres-336791)
![Status: v1.2 shipped](https://img.shields.io/badge/status-v1.2_shipped-success)

</div>

---

## Overview

Kessel closes the **full client loop** for agencies and freelancers — prospect → brief → proposal (with e-sign) → project → time → invoice → client portal — where US-centric tools (HoneyBook, Bonsai, Productive) are fragmented, expensive, and not EU-compliant.

The entry wedge is the **AI proposal engine**: turn a raw client brief into a **proposal plus a priced, ready-to-sign quote**, calibrated on your past won proposals (an AI flywheel, not a GPT wrapper). From that foundation, Kessel expands one module at a time toward the complete loop.

It is a modular monolith, full-stack TypeScript, designed to run with a single `docker compose up` so your data stays on your own infrastructure.

### Why Kessel

- **EU data sovereignty.** Self-host on your own infrastructure (single `docker compose up`); your client data never leaves where you put it. No US-cloud dependency, GDPR-aligned by design.
- **One tool instead of five.** The full client loop in one place, where teams today stitch together a CRM, a proposal tool, a project tracker, a timesheet, and an invoicer.
- **Open-core, not lock-in.** The core is **AGPL-3.0** and free to self-host. A planned proprietary `/ee` module covers enterprise features; the AGPL network clause protects against SaaS resale without contribution (an Odoo-style community + Enterprise structure). See [License](#license).

## Features

### Shipped (v1.0 — AI proposal engine)

- **Minimal CRM** — contacts, deals, and deal status with a filterable list.
- **Proposal & pricing editor** — Tiptap rich-text editor, reusable templates, a pricing grid, and a snapshotted priced quote.
- **AI proposal generation** — brief → priced quote via Claude (`@anthropic-ai/sdk`, strict tool use), calibrated on the won/lost flywheel. Degrades gracefully (503) when no Anthropic key is configured.
- **PDF export** — server-side rendering of the proposal (Puppeteer/Chromium).
- **Public client link + e-sign** — shareable public proposal page, view tracking, and PAdES signature (pdf-lib + PKCS#12, Documenso-style). Signing moves the deal to WON.
- **Flywheel data loop** — won/lost outcomes are recorded into a dataset that feeds back into AI generation.
- **Multi-tenant foundation** — Better Auth organizations, row-level `orgId` scoping at the ORM, RBAC, and cross-org negative tests throughout.

### Shipped (v1.1 — client portal + base loop)

- **Project module** — convert a signed proposal into a project with a frozen budget snapshot, a task list, and status tracking.
- **Stripe payments** — Payment Element deposit on signature, verified webhooks.
- **SEPA Direct Debit** — SEPA deposit option via SetupIntent (mandate collection).
- **Client portal** — separate Vite app, magic-link sign-in, proposals/payments/project status, file upload and download (MinIO).
- **Public API + outgoing webhooks** — `ksl_live_` API keys, `/api/v1/`, HMAC-SHA256-signed webhooks.
- **CRM extensions** — kanban pipeline, client organizations, CSV import.
- **VAT settings + i18n** — VAT settings page, FR/EN dashboard and portal.
- **Per-org branding** — logo and brand colour applied to the client portal.

### Shipped (v1.2 — time, invoicing & profitability)

- **Time tracking** — manual time entries (billable or not), owner approval workflow, server-side start/stop timer, weekly timesheet grid. Entries freeze the hourly and cost rate in force at creation; invoiced entries are locked.
- **Invoicing** — invoices from a fixed project budget, from billable time (time & materials), or from free lines. Gap-free sequential numbering with a separate credit-note series. Draft → Issued → Paid lifecycle, credit notes that release their time entries, deposits deducted from the budget invoice, guards against double billing, PDF download.
- **VAT by rate group** — VAT computed per rate, following the organization's VAT regime.
- **Payments on invoices** — Stripe payment link and public pay page with webhook, manual "paid by transfer" marking, overdue reminders.
- **Legal identity** — seller and buyer identity (e.g. SIREN) with a checklist that must pass before issuance.
- **Factur-X** — Python microservice (`services/facturx`) generating PDF/A-3b with embedded EN 16931 CII XML. Totals are computed once in the API; if the service is unavailable, issuance and API startup are not blocked.
- **Profitability & exports** — per-project profitability (budget vs. time cost vs. invoiced), monthly revenue (invoiced and collected), team utilization, and CSV exports of invoices and time entries for accountants.

### Planned (v2)

- **Chorus Pro / PDP hand-off** — transmission of Factur-X invoices to the French e-invoicing platforms.
- **MCP layer** — Model Context Protocol access to Kessel data.
>
> **Payments — exploration:** alongside the planned Stripe/SEPA path (v1.1), we are exploring [GNU Taler](https://taler.net) as a sovereign, privacy-preserving payment option. This is a roadmap exploration, not a shipped feature.

## Tech Stack

Modular monolith in an **Nx monorepo**, full-stack TypeScript, with strict module boundaries (`@nx/enforce-module-boundaries`): a domain package never imports another, and cross-domain orchestration lives in `apps/api`.

| Layer | Technology |
|-------|-----------|
| Monorepo | Nx 22, pnpm 10 |
| Backend | NestJS 11 + TypeScript |
| Frontend | React 19 / Vite + Feature-Sliced Design + shadcn/ui + TanStack Query |
| Database | PostgreSQL (custom fields via JSONB + GIN) |
| ORM | Prisma (migrations) + Kysely (typed queries) |
| Auth / multi-tenant | Better Auth (org `orgId`, row-level isolation at the ORM) |
| Editor | Tiptap |
| AI | `@anthropic-ai/sdk` (Claude, strict tool use, won/lost flywheel) |
| E-sign | pdf-lib + PKCS#12 + PAdES (Documenso pattern) |
| PDF | Puppeteer / Chromium |
| Storage | MinIO (S3-compatible) |
| Payments | Stripe (Payment Element, SEPA SetupIntent, verified webhooks) |
| Invoicing | decimal.js money math; Factur-X service in Python (FastAPI, WeasyPrint, veraPDF gate) |
| Testing | Vitest + Testcontainers (real Postgres) |
| Self-host | Docker Compose (api + web + facturx + postgres + redis + minio + caddy) |

## Getting Started

### Self-host with Docker (quickest)

> Prerequisites: Docker + Docker Compose.

```bash
git clone https://github.com/assinscreedFC/kessel.git
cd kessel
cp .env.example .env          # fill in secrets (DB, Better Auth, Anthropic, MinIO…)
docker compose up
```

Required before the first start: set `PAYMENT_LINK_SECRET` in `.env` (`openssl rand -base64 48`). Upgrading an existing instance? See [UPGRADE.md](UPGRADE.md).

The API responds on `/api/health`; the dashboard is served through Caddy.

### Local development

> Prerequisites: Node 20+, pnpm 10, and a running PostgreSQL instance (the compose file provides one).

```bash
pnpm install
pnpm prisma migrate dev               # apply migrations (schema in packages/shared/db)
pnpm nx run-many -t build             # build all packages
pnpm nx serve web                     # run the dashboard in dev
```

Run the test suite (spins up a real Postgres via Testcontainers):

```bash
pnpm test                             # vitest run
pnpm nx run-many -t lint              # lint all projects
```

## Environment Variables

Copy `.env.example` to `.env` and fill in real values. Never commit secrets.

| Variable | Description | Example / placeholder |
|----------|-------------|-----------------------|
| `POSTGRES_USER` | Postgres user | `kessel` |
| `POSTGRES_PASSWORD` | Postgres password | `changeme-postgres` |
| `POSTGRES_DB` | Postgres database name | `kessel` |
| `DATABASE_URL` | Connection string used by Prisma and Better Auth | `postgresql://kessel:...@postgres:5432/kessel?schema=public` |
| `BETTER_AUTH_SECRET` | Session/cookie signing key (`openssl rand -hex 32`) | `changeme-32-byte-hex` |
| `BETTER_AUTH_URL` | Trusted public URL (cookies/CSRF) | `http://localhost` |
| `PORT` | NestJS API listen port | `3000` |
| `APP_ORIGIN` | Public origin for client-facing links | `http://localhost` |
| `AI_PROVIDER` | AI provider: `anthropic`, `bedrock` or `openai-compatible`. Empty → AI disabled (generation returns 503). No default provider or model; an incomplete setup stops the API from starting | *(empty)* |
| `KESSEL_AI_MODEL` | Model identifier, required as soon as `AI_PROVIDER` is set | *(empty)* |
| `ANTHROPIC_API_KEY` | Anthropic API key, required for `anthropic` | `changeme-anthropic-api-key` |
| `AI_BASE_URL` | Base URL of the API, required for `openai-compatible` | *(empty)* |
| `AI_API_KEY` | API key for `openai-compatible` (optional, e.g. local server without key) | *(empty)* |
| `AI_AWS_REGION` | AWS region, required for `bedrock` (credentials from the default AWS chain) | *(empty)* |
| `PROCESSOR_AI_NAME` / `PROCESSOR_AI_COUNTRY` / `PROCESSOR_AI_REGION` | AI processor name, country and region shown in the privacy policy (declared by you, never inferred) | *(empty)* |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | MinIO root credentials | `kessel` / `changeme-minio` |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | MinIO access keys used by the API | `kessel` / `changeme-minio` |
| `MINIO_BUCKET` | Bucket for signed PDFs | `kessel-signed` |
| `SIGNING_P12_PATH` | Path to the PKCS#12 cert (path, not a secret) | `/run/secrets/kessel-signing.p12` |
| `SIGNING_P12_PASSPHRASE` | PKCS#12 passphrase (secret) | `changeme-p12-passphrase` |
| `REDIS_URL` | Redis connection string | `redis://redis:6379` |
| `PUPPETEER_SKIP_DOWNLOAD` | Skip bundled Chromium download in container | `true` |
| `PUPPETEER_EXECUTABLE_PATH` | System Chromium path | `/usr/bin/chromium` |
| `STRIPE_SECRET_KEY` | Stripe secret key; the API refuses to boot without it | `sk_test_xxx` |
| `STRIPE_WEBHOOK_SECRET` | Stripe webhook signing secret | `whsec_xxx` |
| `PORTAL_JWT_SECRET` | Client portal JWT signing key (≥ 32 chars, required) | `changeme-portal-secret-min-32-characters` |
| `PORTAL_APP_URL` | Public URL of the client portal (default `http://localhost:5174`) | `http://localhost:5174` |
| `WEBHOOK_ENCRYPTION_KEY` | Encryption key for outgoing webhook secrets (64 hex chars, required) | `openssl rand -hex 32` |
| `API_RATE_LIMIT_PER_MIN` | Per-minute API rate limit (default `100`) | `100` |
| `FACTURX_URL` | Factur-X service URL (set by Docker Compose; optional, best-effort) | `http://facturx:8000` |

See `.env.example` for inline notes and key-generation commands.

## Project Structure

```
kessel/
├── apps/
│   ├── api/         NestJS — orchestration, controllers, DTOs, e2e specs
│   │                (contacts, deals, pricing, proposals, public link/sign, projects, time,
│   │                invoices, payments, portal, public API v1, webhooks, RBAC, health)
│   ├── web/         React/Vite dashboard (Feature-Sliced Design: app/pages/features/entities)
│   └── portal/      React/Vite client portal (magic-link access to proposals, payments, projects)
│
├── packages/
│   ├── ai/          Proposal generation + flywheel (Anthropic generator + fake generator)
│   ├── auth/        Better Auth setup + migrations
│   ├── crm/         Contacts, deals, pipeline
│   ├── invoicing/   Invoices, numbering, credit notes, VAT, Factur-X payload
│   ├── payments/    Stripe payments and deposits
│   ├── portal/      Client portal domain (magic-link sessions)
│   ├── projects/    Projects and budget snapshots
│   ├── proposals/   Quotes, templates, PDF, e-sign, money/token helpers, outcomes, delivery
│   ├── shared/      Cross-cutting contracts, Tiptap extensions
│   │   └── db/      Prisma schema, tenant-scoped client, isolation specs
│   └── timetrack/   Time entries, timer, timesheets
│
├── services/
│   └── facturx/     Python (FastAPI) Factur-X microservice: PDF/A-3b + EN 16931 XML (uv-managed)
│
├── docker-compose.yml · Caddyfile · nx.json · pnpm-workspace.yaml
```

Multi-tenancy: every scoped model carries `orgId` and is accessed through `forOrg(orgId)` (Prisma `$extends`, `SCOPED_MODELS` allow-list) or scoped via its parent. Cross-org negative tests are enforced to prevent false-green isolation.

## Status

**Honest snapshot: roughly 70% of the full product vision.** This is a working codebase, not a scaffold.

- **v1.0 — AI proposal engine: shipped** (2026-06-13). The full prospect → AI-generated priced proposal → public link → PAdES e-sign → won/lost flywheel loop is implemented and tested (real-Postgres integration tests via Testcontainers).
- **v1.1 — Client portal + base loop: shipped** (2026-06-16). Projects, Stripe and SEPA deposits, client portal, public API with outgoing webhooks, CRM extensions, VAT settings, FR/EN, branding.
- **v1.2 — Time, invoicing & profitability: shipped** (2026-10-19). Time tracking, invoicing with sequential numbering and credit notes, Factur-X output, invoice payments, profitability dashboards, and CSV exports.
- **Next: Chorus Pro / PDP hand-off and the MCP layer.** Not started.

What works now: CRM (contacts, deals, kanban pipeline, client organizations), pricing grid, Tiptap proposal/template editor with autosave, AI generation, PDF export, public proposal page with e-sign, won/lost dataset, projects with deposits (Stripe, SEPA), client portal, public API and webhooks, time tracking and timesheets, invoicing (budget, time-based, or free lines) with Factur-X, profitability and accountant exports, multi-tenant auth + RBAC, Docker Compose self-host.

What is still WIP: Chorus Pro / PDP hand-off, MCP layer.

## Contributing

Kessel is open source and contributions are welcome — issues, bug reports, and pull requests.

- The codebase follows strict Nx module boundaries and multi-tenant isolation conventions; please keep PRs scoped to one module and include tests (Vitest + Testcontainers).
- Contributions to the AGPL core are accepted under AGPL-3.0.

Open an issue to discuss larger changes before starting.

## License

[AGPL-3.0](LICENSE). The core is free and self-hostable. A proprietary `/ee` directory (planned) will cover enterprise features (SSO, advanced RBAC, white-label). The AGPL network clause protects against SaaS resale without contribution — an Odoo-style structure (community + Enterprise + integrator + future marketplace).

---

Built and maintained by [SolidScale](https://solidscale.tech), the applied-AI studio for European companies, and [@assinscreedFC](https://github.com/assinscreedFC). Issues and pull requests welcome.
