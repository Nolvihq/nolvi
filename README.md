<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/nolvi-logo-horizontal-light.svg">
  <img src="docs/assets/logo/nolvi-logo-horizontal.svg" alt="Nolvi" width="320">
</picture>

# Nolvi

**The open-source OS for agencies and freelancers.** CRM, proposals, projects, time tracking and invoicing in one
self-hostable application, built for French and EU compliance.

**Live demo:** <https://nolvi.solidscale.tech>, account `demo@example.com` / `NolviDemo2026` (data reset every night).

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
![Monorepo: Nx](https://img.shields.io/badge/monorepo-Nx-143055)
![Backend: NestJS](https://img.shields.io/badge/backend-NestJS-e0234e)
![Frontend: React](https://img.shields.io/badge/frontend-React_19-61dafb)
![Database: Postgres](https://img.shields.io/badge/database-Postgres-336791)
![Status: v1.5 shipped](https://img.shields.io/badge/status-v1.5_shipped-success)

[Self-hosting](docs/self-hosting.md) · [Contributing](CONTRIBUTING.md) · [Discussions](https://github.com/nolvihq/nolvi/discussions) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md)

</div>

## Why Nolvi

An agency or a freelancer runs the same loop for every client: prospect, brief, proposal, signature, project,
time, invoice, payment. Most teams stitch it together from a CRM, a proposal tool, a project tracker, a timesheet
and an invoicing tool, each with its own copy of the client.

- **One loop, one database.** Nolvi covers the loop from the first contact to the paid invoice, and the client
  follows their proposals, payments and project in a portal.
- **Proposals from a brief.** The AI proposal engine turns a raw client brief into a proposal with a priced
  quote, calibrated on your past won proposals. You choose the AI provider and the model; there is no
  default, and Nolvi runs without AI.
- **French e-invoicing compliance.** Invoices carry Factur-X (PDF/A-3b with EN 16931 XML), follow the legal
  numbering rules. Transmission to an approved e-invoicing platform is built for the French reform, but not yet
  connected to a platform in production (see [E-invoicing transmission](#e-invoicing-transmission)).
- **Your data on your infrastructure.** Nolvi is AGPL-3.0 and runs with Docker Compose on your own server.

## Features

Everything below is shipped in v1.5. See [CHANGELOG.md](CHANGELOG.md) for the details of each release.

### CRM

Contacts, client organisations, deals with a kanban pipeline, CSV import. Clients carry their legal identity
(SIREN, SIRET, public-sector routing) for invoicing.

### Proposals and AI

Rich-text proposal editor with templates and a pricing grid, AI generation of a priced proposal from a brief,
PDF export, a public proposal link with view tracking and simple electronic signature (sealed by the server). Signing marks the deal as
won and feeds the dataset of won proposals that the AI uses as examples. Lost proposals are recorded with their
reason, but the AI does not use them yet. Several AI providers (`anthropic`, `bedrock`, `openai-compatible`) with
per-organisation settings and monthly quotas.

### Projects

A signed proposal becomes a project with a frozen budget, a task list and a status. Deposits are paid by card or
SEPA Direct Debit through Stripe, and per-project profitability compares budget, time cost and invoiced amount.

### Time tracking

Manual entries, a server-side timer, a weekly timesheet and an approval workflow. Each entry keeps the rate in
force when it was created, and invoiced entries are locked.

### Invoicing and Factur-X

Invoices from a fixed budget, from billable time or from free lines; gap-free numbering with a separate
credit-note series; deposit invoices deducted per VAT rate; VAT per rate group; payment links and overdue
reminders; a blocking legal checklist before issue. A Python service produces Factur-X PDF/A-3b files with
EN 16931 XML, checked by veraPDF and schematron in CI. The service also runs on its own, for any app that needs
Factur-X files: see [Factur-X service on its own](docs/facturx-api.md). Monthly revenue and CSV exports for accountants.

### E-invoicing transmission

Issued invoices can be transmitted to business clients through an approved platform (SUPER PDP), with lifecycle
statuses and the collected status pushed back. Public-sector clients are routed through Chorus Pro. This feature
is ready and tested, but not yet connected to an approved platform in production: no run with live platform
accounts has been done.

### Client portal

A separate application where clients sign in with a magic link and see their proposals, payments and project
status, and exchange files. Branding follows the organisation's logo and colour.

### Public API and webhooks

A REST API under `/api/v1` with `nolvi_live_` API keys and rate limiting, and outgoing webhooks signed with
HMAC-SHA256.

### MCP server for AI assistants

An MCP server at `/mcp` lets an AI assistant read Nolvi data and prepare drafts, with OAuth for connectors.
It never issues, sends, signs, deletes or transmits anything. The connection with hosted assistants is proven
by tests, not yet by an end-to-end run with a live assistant account.

The server is listed on Glama, where you can browse its tools:

[![Nolvi MCP server](https://glama.ai/mcp/servers/Nolvihq/nolvi/badges/card.svg)](https://glama.ai/mcp/servers/Nolvihq/nolvi)

The dashboard and the portal are available in French and English. Organisations get a GDPR export, organisation
deletion and the list of subprocessors.

## Screenshots

![From a deal to an issued invoice, in under 20 seconds](docs/assets/capture-07-demo-loop.gif)

| | |
|---|---|
| ![CRM pipeline with deals by stage](docs/assets/capture-01-pipeline.png) | ![Public proposal with its quote and the signature form](docs/assets/capture-03-proposal-signature.png) |
| ![Issued invoice with VAT totals and the Factur-X download](docs/assets/capture-04-invoice-facturx.png) | ![Client portal with the agency's logo and colour](docs/assets/capture-05-client-portal.png) |

All data shown is fictional. The captures still to produce are listed in
[docs/readme-captures.md](docs/readme-captures.md).

## Quick start

Nolvi needs a machine with Docker and Docker Compose v2. The full path, from a blank
machine to the first account, is in [docs/self-hosting.md](docs/self-hosting.md).

From source, with Node.js 22 to generate the secrets:

```bash
git clone https://github.com/nolvihq/nolvi.git
cd nolvi
node scripts/init-env.mjs
docker compose -f docker-compose.yml --env-file .env up -d --build
```

`scripts/init-env.mjs` writes `.env` with fresh secrets. Do not copy `.env.example` as is: in production the API
refuses to start while one of its example secrets is still in use (see [UPGRADE.md](UPGRADE.md)).

With release images: download `docker-compose.release.yml`,
`nolvi.env.example` and `Caddyfile` from the release, write `.env`, then run:

```bash
docker compose -f docker-compose.release.yml --env-file .env up -d
```

The API prints an installation code in its logs; enter it on the sign-in page to create the first account.

## Self-hosting

[docs/self-hosting.md](docs/self-hosting.md) covers the required variables, domains and HTTPS with Caddy, the
client portal origin, backup and restore, updates, uninstalling and the known limitations.
[UPGRADE.md](UPGRADE.md) covers upgrading an existing instance.

## Development

Prerequisites: Node 22 or later, pnpm 10 through Corepack, Docker with Compose v2 and Git.

```bash
git clone https://github.com/nolvihq/nolvi.git
cd nolvi
corepack enable
pnpm dev:setup
pnpm dev
```

`pnpm dev:setup` installs the dependencies, writes the env files with generated secrets, starts PostgreSQL,
MinIO and Mailpit, applies the migrations and loads demo data. `pnpm dev` starts the API, the dashboard
and the portal in watch mode. Tests, conventions and the pull request flow are in
[CONTRIBUTING.md](CONTRIBUTING.md); the module contract is in [MODULES.md](MODULES.md), and coding agents start
from [AGENTS.md](AGENTS.md).

Stack: Nx monorepo, NestJS 11 API, React 19 and Vite front ends, PostgreSQL with Prisma migrations, Better Auth
with row-level organisation isolation, MinIO storage, Stripe payments, and a Python (FastAPI) Factur-X service.
Tests use Vitest with Testcontainers against a real PostgreSQL.

## Status

- **v1.0, AI proposal engine: shipped** (2026-06-13).
- **v1.1, client portal and base loop: shipped** (2026-06-16).
- **v1.2, time, invoicing and profitability: shipped** (2026-10-19).
- **v1.3, compliance and distribution: shipped** (2026-11-29). E-invoicing transmission, Chorus Pro routing,
  the MCP server, several AI providers, protected signup and GDPR tools.
- **v1.4: released** (v1.4.0, 2026-12-05). Local disk storage and release artefacts for installs without Docker.
- **v1.5: released** (v1.5.0, 2026-12-11). Bank reconciliation, single sign-on (OIDC), refunds on credit notes,
  and a public API for integrations (contacts, deals, invoices, time, webhooks, OpenAPI).
  Later changes are listed under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).

## FAQ

**Can I use Nolvi for my own agency for free?** Yes. Everything outside `ee/` is under AGPL-3.0, and Nolvi runs
without `ee/`: you can run it on your own server, for your own business, at no cost.

**What does the AGPL ask of me?** If you modify Nolvi and let other people use your modified version over a
network, you must offer them the source code of your modifications under the same licence. Running the
unmodified code for your own team asks nothing more. This is a plain summary, not legal advice: the
[LICENSE](LICENSE) text is the reference.

**Can I charge clients for hosting Nolvi?** The AGPL does not forbid it. The same rule applies: the source of
what you run, including your changes, stays available to the people who use it.

**Why a Contributor License Agreement?** The repository also holds an `ee/` directory under a separate,
source-available license (see [What is `ee/`?](#what-is-ee)). The [CLA](.github/CLA.md) lets contributions to the
AGPL core stay compatible with it. You keep the copyright on your contribution.

**Does Nolvi work without AI?** Yes. There is no default AI provider: without one configured, the AI features
are unavailable and the rest runs.

**Does Nolvi send telemetry?** No analytics SDK is included in the application.

**Does Nolvi back up my data?** No. Backups are yours to run; see
[Backup and restore](docs/self-hosting.md#backup-and-restore).

**Is e-invoicing transmission live?** The code is ready and tested, but not yet connected to an approved platform
in production. See [E-invoicing transmission](#e-invoicing-transmission).

**Is there a hosted version?** The Maintainer also operates a managed installation for agencies, through
[SolidScale](https://solidscale.tech/nolvi).

## Community

- Questions and ideas: [GitHub Discussions](https://github.com/nolvihq/nolvi/discussions).
- Bugs and feature requests: open an issue with one of the issue forms.
- Security issues: do not open a public issue, follow [SECURITY.md](SECURITY.md).
- Contributions: read [CONTRIBUTING.md](CONTRIBUTING.md). Pull requests need a signature of the
  [Contributor License Agreement](.github/CLA.md), done by a comment on the pull request.
- Everyone follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## AGPL FAQ

These answers come from the text of the [LICENSE](LICENSE), mainly sections 2, 4 to 6 and 13. They are the project's
reading of that text, not a ruling.

### Can I run Nolvi for my business?

Yes. Section 2 of the license "explicitly affirms your unlimited permission to run the unmodified Program". Running
your own copy for your own work asks nothing of you in return: the source-sharing duty of section 13 applies only
"if you modify the Program".

### Can I modify it for internal use?

Yes. Section 2 lets you "make, run and propagate covered works that you do not convey, without conditions". If other
users interact with your modified version over a network, section 13 can apply, as the next answer explains.

### What does section 13 require?

If you modify Nolvi, your modified version "must prominently offer all users interacting with it remotely through
a computer network (if your version supports such interaction) an opportunity to receive the Corresponding Source".
The source has to be available from a network server at no charge. Whether your own staff count as users
interacting remotely depends on your situation. Ask a lawyer.

### Can I offer it to my clients without modifying it?

Section 13 is triggered by modification, so an unmodified copy does not trigger it. If you hand copies of Nolvi to
other people, sections 4 to 6 apply: keep the license notices, and provide the source along with the copies.
Whether a given arrangement counts as handing over copies is another question for a lawyer.

### Are my data and documents covered?

Output from running a program is covered by the license "only if the output, given its content, constitutes a
covered work" (section 2). Your contacts, proposals and invoices are not Nolvi code, and the project makes no claim
on them.

### What is `ee/`?

A directory under a different license, the Nolvi Enterprise License in `ee/LICENSE`. It is source-available: you can
read, copy and modify it for development and testing, and production use needs a license from the maintainer.
Everything outside `ee/` is AGPL-3.0. No paid feature exists today, and Nolvi runs without `ee/`.

### Can I fork and host Nolvi?

Yes, under the AGPL. If you modify it and your version supports remote users, section 13 applies: offer them the
source of your version. Nolvi builds and passes its tests without `ee/`, so a fork can drop that directory. Keeping
`ee/` in production needs a license from the maintainer.

### How do contributions work, and what is the CLA?

You sign the [CLA](.github/CLA.md) once, by a comment on your first pull request, and you keep the copyright on your
work. The CLA lets the maintainer license a contribution under the AGPL for the core, and under a proprietary
license for `ee/`. Pull requests from outside the maintainer team do not touch `ee/` unless the maintainer agreed
first: see [CONTRIBUTING.md](CONTRIBUTING.md).

### Is this legal advice?

No, it is not legal advice. Read the license text, and ask a lawyer about your own case, especially for staff
access, hosting for clients or anything involving `ee/`.

## License

Nolvi is licensed under [AGPL-3.0](LICENSE), except the `ee/` directory. That directory is under the Nolvi
Enterprise License (`ee/LICENSE`): you can read, copy and modify it for development and testing, and running it
in production needs a license from the maintainer. No paid feature exists yet, and Nolvi runs without `ee/`.
Third-party components and their licences are listed in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

Maintained by [@assinscreedFC](https://github.com/assinscreedFC) ([SolidScale](https://solidscale.tech)).
