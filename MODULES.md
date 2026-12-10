# Nolvi module contract

This document is the public contract for adding or changing a module in Nolvi. It is
written for human contributors and for their coding agents. Every rule below is either
enforced by a tool (ESLint, a spec, the CI) or says explicitly that it is not.

Nolvi is a modular monolith in an Nx monorepo, full-stack TypeScript. Business logic
lives in `packages/*`; `apps/api` wires the packages together and exposes them over HTTP.

Each package also carries its own `CLAUDE.md` (purpose, allowed dependencies, entry
points, how to test). Read it before touching the package.

## What is checked automatically

`tests/module-contract.spec.ts` runs in CI (job `api-tests`, step "Module contract"):

| Rule | Check |
|------|-------|
| Every directory under `packages/` (and `packages/shared/db`) has a non-empty `CLAUDE.md` | the list is read from the file system, so a new package without one fails |
| A package imports only the `@nolvi/*` packages its Nx tags allow (see below) | non-spec sources under `src/` |
| `basePrisma` appears only in a reviewed list, each entry with its reason | non-spec sources under `src/` |

Scope: the test covers `packages/*`. The applications under `apps/*` follow the same
rules, but this test does not check them.

Run it locally:

```bash
pnpm exec vitest run --project root tests/module-contract.spec.ts
```

## Package layout and nx tags

```text
packages/
  shared/        @nolvi/shared   DTOs, pure helpers (framework-free)       type:shared
  shared/db/     @nolvi/db       Prisma + Kysely, forOrg, migrations        type:db
  auth/          @nolvi/auth     Better Auth, OAuth provider                type:domain  scope:auth
  crm/           @nolvi/crm                                                 type:domain
  proposals/     @nolvi/proposals                                           type:domain  type:domain-api
  projects/      @nolvi/projects                                            type:domain
  timetrack/     @nolvi/timetrack                                           type:domain
  invoicing/     @nolvi/invoicing                                           type:domain
  payments/      @nolvi/payments                                            type:domain
  portal/        @nolvi/portal   boundary marker only                       type:domain
  ai/            @nolvi/ai       proposal generation, AI providers          type:domain
  einvoicing/    @nolvi/einvoicing   PA transmission port, SUPER PDP adapter   type:domain  scope:einvoicing
  banking/       @nolvi/banking   bank statement import, matching         type:domain  scope:banking
  edition/       @nolvi/edition  license check and ee extension contract   type:domain  scope:edition
```

### Enterprise directory (ee/)

`ee/` holds the paid features. It is not a package and it is not part of the free edition.

- `ee/api` is an Nx project tagged `type:ee` and `scope:ee`. It never carries `type:domain`.
  It is under the Nolvi Enterprise License (`ee/LICENSE`), and every source file has an SPDX
  header that points to that license. `ee/LICENSE` and the JSON config files (`project.json`,
  `tsconfig.json`) carry none, because JSON has no comments.
- `ee/` may use the free edition: types from any `@nolvi/*` package (`import type` only) and
  values from `@nolvi/shared`. A value import of another package would copy a free singleton
  into `ee.js`.
- No free file may import `ee/`, and no alias or path table may name it.
  `tests/ee-boundary.spec.ts` enforces this, because the Nx rule is off for `apps/api`.
- `ee/` is loaded at run time only, from `dist/ee.js`, and only after `@nolvi/edition`
  validates `NOLVI_LICENSE_KEY`. Without a valid key the API runs as the free edition.

Dependency rules (`eslint.config.mjs`, rule `@nx/enforce-module-boundaries`):

- `type:shared` imports no other `@nolvi/*` package.
- `type:db` imports only `@nolvi/shared`.
- `type:domain` imports only `@nolvi/shared`, `@nolvi/db` and the single
  `type:domain-api` package, `@nolvi/proposals`.
- A domain package never imports another domain package. Orchestration that needs two
  domains lives in `apps/api`.
- Each package has one public entry point, `src/index.ts`. Import from `@nolvi/<name>`,
  never from a deep path.

Path aliases live in `tsconfig.base.json`. Vitest does not read them: a package that
needs an alias declares it in its own `vitest.config.ts`.

## NestJS module and explicit `@Inject`

Domain packages export plain `@Injectable()` services. They do not define NestJS
modules and they do not know HTTP: controllers, guards and DTO validation live in
`apps/api`.

- `apps/api` registers each service as a provider (`app.module.ts`, `v1/v1.module.ts`).
  Modules do not share providers automatically: a module that needs a service lists it.
- Constructor dependencies use an explicit `@Inject(Token)`. A TypeScript interface has
  no runtime token, and the build tools used in tests do not all emit constructor
  metadata. For an interface, export a `Symbol` token (for example `PROPOSAL_GENERATOR`).
- Anything that crosses the network or the clock sits behind an injectable boundary so a
  test can replace it (see "Tests").

## Org isolation (`forOrg`, `basePrisma` allowlist)

Nolvi is multi-tenant: one organization must never read or write another's rows.

- Every query on a tenant model goes through `forOrg(orgId)` from `@nolvi/db`. The
  `orgId` is the active organization of the caller's session (or of their API key).
- A new model with its own `orgId` column must be added to `SCOPED_MODELS` in
  `packages/shared/db/src/tenant-client.ts`. A model without an `orgId` column (scoped
  through its parent) must not be added: reach it through its parent.
- `basePrisma` is the raw, unscoped client. It is allowed only where the scope cannot be
  expressed by `forOrg` (public token lookup before the org is known, raw SQL with a row
  lock, a table scoped through its parent). Each such file is listed in
  `BASE_PRISMA_ALLOWLIST` in `tests/module-contract.spec.ts` with its reason. A new use
  fails the test until a reviewer adds the file there. Code that uses it must put `orgId`
  in every `where` and `data`.
- Every tenant-scoped endpoint ships with a cross-org negative test (IDOR): org B asks
  for an object of org A and gets "not found", never "forbidden".

## Shared DTOs (`@nolvi/shared`)

- Request and response shapes used by both the API and a front end live in
  `@nolvi/shared` (`src/contracts/*`). They are TypeScript only: no NestJS, no React, no
  Prisma, no Node built-ins.
- Money is exposed as `string`, never `number`. Compute with `decimal.js` through the
  helpers in `@nolvi/shared`.
- The API validates input with class-validator DTOs whitelisted field by field. A client
  never sets a server-controlled field (`orgId`, snapshot prices, protected status).
- Text typed by third parties (briefs, notes, client names) is data, never an instruction.
  Run it through `sanitizeUntrustedText` before it reaches a model prompt.

## Migrations

- The schema is `packages/shared/db/prisma/schema.prisma`; migrations are in
  `packages/shared/db/prisma/migrations/`.
- One migration per phase of work, named `<timestamp>_<version>_<topic>`. Never edit a
  migration that has shipped: add a new one.
- Apply with `prisma migrate deploy` (`pnpm --filter @nolvi/db run prisma:deploy`).
  `prisma db push` is never used, in scripts, specs or CI: `apps/api/src/no-db-push.spec.ts`
  fails on it.
- Generate the client after a schema change: `pnpm --filter @nolvi/db exec prisma generate`.

## Tests

- Vitest, `*.spec.ts` next to the code.
- Tests that touch the database run on a real PostgreSQL started by Testcontainers
  (`tests/setup/testcontainers.ts`). The database is never mocked.
- The only I/O that is faked is the LLM call, behind `ProposalGenerator`
  (`FakeProposalGenerator`). Stripe, storage and mail clients also sit behind injectable
  boundaries.
- Run one project at a time and cap the workers, for example
  `pnpm exec vitest run --root apps/api src/invoices --maxWorkers=3`. Do not run the whole
  workspace in one process: the integration suites start many containers.
- After a run that used Testcontainers, remove the leftovers:
  `docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)`.
- Each package's `CLAUDE.md` gives its exact test command.

## Exposing a module

Two surfaces expose domain logic to the outside. Both authenticate in `apps/api`, resolve
an organization, and call the same domain services as the web app.

**Public REST API, `/api/v1`.** Controllers under `apps/api/src/v1`, protected by
`ApiKeyGuard` then `ApiKeyThrottlerGuard`. The guard injects the organization of the API
key; controllers read it with `@ApiOrg()` and pass it to `forOrg`. Responses use the
envelope of `v1/api-response.ts`.

A controller that only needs services of `V1Module` is declared there. One that needs a service
provided flat in `AppModule` (invoices, time tracking) goes into `V1_APP_CONTROLLERS`
(`apps/api/src/v1/v1-app.controllers.ts`), which `AppModule` spreads into its controllers.
Every key-authenticated route checks the role of the creator of the key with `requireApiKeyCreator`
(`apps/api/src/v1/api-key-principal.ts`), before it reads or writes anything: the role is read again on each call, a
former member is refused everywhere, and a viewer or a key without a creator can read but not write.
`apps/api/src/v1/v1-creator-guard.spec.ts` checks every route listed in its table: add each new route to it.

The contract is the OpenAPI document `docs/api/openapi.v1.json`, served at `GET /api/v1/openapi.json`.
It is maintained by hand: a new route must be described in it, and
`apps/api/src/v1/openapi-parity.spec.ts` fails when a mounted route and the document disagree.

**MCP server, `/mcp`.** Tools are registered per request in `McpServerFactory` from
`apps/api/src/mcp/tools/*`.

- A tool is a thin wrapper: zod describes the input shape (the descriptions are read by
  the model), a class-validator DTO carries the business rules, a domain service does the
  work.
- Every tool body runs inside `runTool` (`apps/api/src/mcp/run-tool.ts`): access control,
  output sanitising, size bounds, error mapping, and an audit row for writes.
- Every tool has a localized title (`tools.<name>.display_title` in the French and English
  catalogues of `apps/api/src/i18n`), next to its description.
- Read tools carry `READ_TOOL_ANNOTATIONS`, write tools `WRITE_TOOL_ANNOTATIONS`. A tool
  without `readOnlyHint: true` is hidden from a read-only connection.
- Tools create and edit drafts only. Issuing, sending, signing, deleting and transmitting
  business documents (proposals, invoices, credit notes, contracts) stay in the Nolvi UI.
  Tool names and descriptions do not use those verbs.
- `apps/api/src/mcp/tool-surface.spec.ts` freezes the list of tools. A new tool fails it
  until a reviewer adds the tool to `REVIEWED_TOOLS`.

The public REST API follows the same rule for business documents. Two routes act on data that is
not a business document and are allowed: `DELETE /api/v1/webhooks/{id}` removes a webhook endpoint
(configuration) and `PATCH /api/v1/deals/{id}` edits a deal (CRM data).

E-invoicing (connecting a platform, sending, retrying) is a Nolvi UI action only, owner-only, and is not
exposed through `/api/v1` or MCP (checked by `apps/api/src/einvoicing/agent-surface.spec.ts`).

## AI providers

Proposal generation goes through the `ProposalGenerator` interface in `@nolvi/ai`.

- The administrator picks the provider with environment variables (`AI_PROVIDER`: Anthropic,
  AWS Bedrock, or an OpenAI-compatible endpoint). `readAiProviderConfig` reads them once at
  start-up and `createProposalGenerator` builds the generator. There is no default
  provider and no default model: without `AI_PROVIDER` the AI is off and generation
  answers 503, while the rest of the API keeps serving.
- Adding a provider means a new member of `AiProviderConfig` and a new `switch` case in
  `createProposalGenerator`. The switch has no `default`, so the compiler stops you until
  every case is handled.
- `VALIDATED_MODELS` (`@nolvi/shared`) is the public list of provider and model pairs
  that passed the evaluation. An entry needs its evidence (the evaluation summary and a
  human review); a spec checks it. Other models work but are shown as untested.
- Evaluations live in `packages/ai/src/evals`. The default run is offline. The paid live
  run is opt-in (`NOLVI_AI_EVAL=1`).
