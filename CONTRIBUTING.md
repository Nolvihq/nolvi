# Contributing to Nolvi

Thanks for your interest in Nolvi, the open-source OS for agencies and freelancers.
Bug reports, feature discussions, documentation, translations and pull requests are welcome.

## Ground rules

- Be respectful: see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Open an issue or a discussion **before** starting a large change, so that we agree on the approach first.
- Security issues are reported privately, never in a public issue: see [SECURITY.md](SECURITY.md).
- Nolvi is licensed under [AGPL-3.0](LICENSE). Every contributor signs the
  [Contributor License Agreement](.github/CLA.md) once, on their first pull request (see [CLA](#cla)).

## Development setup

Prerequisites:

- Node 22 or later.
- pnpm 10.29.3, the version pinned in the `packageManager` field of `package.json`. Corepack provides it:
  `corepack enable`.
- Docker with Compose v2 (`docker compose version`).
- Git.

Clone the repository, then run the single setup command:

```bash
git clone https://github.com/nolvihq/nolvi.git
cd nolvi
corepack enable
pnpm dev:setup
```

`pnpm dev:setup` checks the prerequisites, installs the dependencies (`pnpm install --frozen-lockfile`), writes `.env`
and `.env.local` with freshly generated secrets, starts PostgreSQL, MinIO and Mailpit with Docker Compose,
waits for PostgreSQL, applies the migrations and loads demo data. It never overwrites an existing env file and can be
run again at any time: migrations converge and the seed creates no duplicates. It prints no secret value.

Add `--with-facturx` to also build and start the Factur-X service (needed only to work on Factur-X invoices):

```bash
pnpm dev:setup --with-facturx
```

## Running the app

```bash
pnpm dev
```

This starts the API, the dashboard and the client portal in watch mode:

| Service | URL |
|---------|-----|
| Dashboard | http://localhost:5173 |
| Client portal | http://localhost:5174 |
| API | http://localhost:3000 |
| Mailpit (emails caught in development) | http://localhost:8025 |

The first account is created with the installation code that the API prints in the output of `pnpm dev` (the line
contains `Code d'installation`). Enter it on the sign-in page of the dashboard. Every email the app sends in
development (verification, magic links, password reset) lands in the Mailpit inbox.

## Architecture and conventions

Nolvi is a modular monolith in an Nx monorepo, full-stack TypeScript.

- **Read the module contract first:** [MODULES.md](MODULES.md) describes the rules for a module, and each package has
  its own `CLAUDE.md` (role, allowed dependencies, entry points, how to test). [AGENTS.md](AGENTS.md) is the entry
  point for coding agents, and `.claude/skills/` holds step-by-step recipes for the common extensions (new module,
  MCP tool, public API endpoint, AI provider).
- **Module boundaries are enforced** (`@nx/enforce-module-boundaries`). A domain package (`packages/*`) never imports
  another; cross-domain orchestration lives in `apps/api`. Keep a pull request scoped to one module where possible.
- **Multi-tenant isolation is critical.** Every tenant query goes through `forOrg(orgId)` from `@nolvi/db`. A new use
  of the raw client needs a review.
- **DTOs are whitelisted** (class-validator). Never accept server-controlled fields (rates, snapshot prices, `orgId`,
  protected status) from a client DTO.
- **Money is exposed as `string`** in output DTOs, never `number`; use decimal.js for calculations.
- **Invoice totals are computed once, in the API.** The Factur-X service renders precomputed values.
- **Schema changes are migrations** applied with `prisma migrate deploy`.
- **The product is bilingual.** French catalogue values are the source, English follows; see the Translations section
  of [AGENTS.md](AGENTS.md).
- **Errors** are typed NestJS exceptions, fail-closed, never swallowed silently.

## Tests

Tests use Vitest, with `*.spec.ts` files next to the code. Integration tests start real PostgreSQL databases with
Testcontainers: there is no mocking of real I/O. A cross-organisation negative test (a user of another organisation
cannot read or change the data) is mandatory for every tenant-scoped endpoint.

Run one project at a time and cap the workers. Do not run the whole workspace in one process: the integration suites
start many databases.

```bash
pnpm exec vitest run --root apps/api src/mcp --maxWorkers=3
pnpm exec vitest run --root packages/ai
pnpm exec vitest run --project root tests/module-contract.spec.ts tests/agent-ready.spec.ts
```

Each package's `CLAUDE.md` gives its exact command. After a run that used Testcontainers, remove the leftover
containers:

```bash
docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)
```

The translation guards run in the root project:

```bash
pnpm exec vitest run --project root tests/i18n-parity.spec.ts tests/i18n-keys.spec.ts tests/i18n-hardcoded-french.spec.ts tests/i18n-docs.spec.ts
```

Lint with `pnpm lint`.

The Factur-X service is a separate Python 3.13 project outside the pnpm workspace, managed by
[uv](https://docs.astral.sh/uv/). Run its tests from its directory:

```bash
cd services/facturx
uv sync --frozen
uv run pytest -x
```

See [services/facturx/README.md](services/facturx/README.md) for the PDF/A conformance gate, which runs in the Docker
image.

## Contribution flow

### Fork

Fork the repository on GitHub and clone your fork. Add the main repository as `upstream` to keep `main` up to date:

```bash
git remote add upstream https://github.com/nolvihq/nolvi.git
git fetch upstream
```

### Branch

Create a branch from an up-to-date `main`, named after the type of change, for example `feat/recurring-invoices`,
`fix/portal-magic-link` or `docs/self-hosting`.

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `refactor:`, `docs:`,
`test:`, `chore:`, `perf:`, `ci:`, with an optional scope (`fix(invoices): ...`). Keep each commit atomic. The
maintainers write commit messages in French, like the existing history; external contributors may write them in
English. Do not add a `Co-Authored-By` trailer or any other AI attribution.

### Tests

Add or update the tests of your change, and run the projects you touched as shown in [Tests](#tests). When you change
user-facing text, update the French and English catalogues together. Contributor and operator documentation is written
in English.

### Pull request

Push your branch to your fork and open a pull request against `main`. Fill in the template: what changes and why, the
related issue, how to test, and the checklist. Keep the pull request focused; a large change is easier to review in
several pull requests.

### The `ee/` directory

`ee/` holds source-available code under the Nolvi Enterprise License, not the AGPL. Pull requests from outside the
maintainer team do not touch `ee/` unless the maintainer has agreed to it in an issue first. A pull request that
changes `ee/` without that agreement is closed. The free edition never depends on `ee/`.

### CLA

On your first pull request, the CLA check asks you to sign the [Contributor License Agreement](.github/CLA.md). Read it,
then sign by posting this exact comment on the pull request:

```text
I have read the Nolvi CLA v1 and I hereby sign it.
```

The signature is recorded once and covers your later pull requests. If the check does not update, comment `recheck` to
run it again. When the CLA changes version, every contributor signs the new version once.

### Review

The code owners listed in [.github/CODEOWNERS](.github/CODEOWNERS) review the pull request. Continuous integration must
pass: lint, tests and the repository guards. Answer the review comments with new commits on the same branch.

### Merge

Once approved and green, a maintainer merges the pull request with a squash merge. You can then delete your branch.

## Dependency changes

Add a dependency to the package that uses it and commit the updated `pnpm-lock.yaml`. When `apps/api` and a package
declare the same dependency, they must use the same version specifier: `tests/api-dependency-pins.spec.ts` fails
otherwise. Check the licence of every new dependency, then regenerate the third-party notices and commit the result:

```bash
node scripts/licenses-audit.mjs write
```

## Questions

Ask in [GitHub Discussions](https://github.com/nolvihq/nolvi/discussions), or open a
[GitHub issue](https://github.com/nolvihq/nolvi/issues) for a bug or a concrete feature request.
