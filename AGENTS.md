# Nolvi: guide for coding agents

Nolvi is the open-source OS for agencies and freelancers (self-hostable): CRM, proposals,
projects, time tracking and invoicing. It is a modular monolith in an Nx monorepo, full-stack
TypeScript (NestJS API in `apps/api`, React front ends in `apps/web` and `apps/portal`,
business logic in `packages/*`).

This file is the entry point for Codex and any other coding agent. Claude Code reads the
same material through `.claude/skills/`.

## Read this first

| What | Where |
|------|-------|
| The public module contract (tags, isolation, DTOs, migrations, tests, exposure) | `MODULES.md` |
| What each package is for, what it may import, how to test it | `packages/<name>/CLAUDE.md` (and `packages/shared/db/CLAUDE.md`) |
| How to contribute | `CONTRIBUTING.md` |
| Upgrading an instance and environment variables | `UPGRADE.md` |
| Security reporting | `SECURITY.md` |
| Releasing and the maintainer checklist before going public | `RELEASING.md` |

## Skills

Step-by-step recipes for the four common extensions live in `.claude/skills/<name>/SKILL.md`.
Each file starts with a `name` and a `description` line, then "When to use", "Steps",
"Checklist" and "Pitfalls". They are plain Markdown: read them directly if your tool does not
load skills.

| Skill | Use it to |
|-------|-----------|
| `add-module` | add a domain package under `packages/` and wire it into the API |
| `add-mcp-tool` | add a tool to the MCP server (`/mcp`) |
| `add-v1-endpoint` | add an endpoint to the public REST API (`/api/v1`) |
| `add-ai-provider` | add an AI provider behind `ProposalGenerator` |

## Language

- Code comments, commit messages and user-facing text are in **French**, like the existing history.
- Documents for agents and contributors (this file, `MODULES.md`, the `CLAUDE.md` files, the
  skills) are in **English**.
- Operator documentation is also in **English**: `UPGRADE.md` and the comments of the configuration
  templates (`.env.example`, `docker-compose.yml`, `docker-compose.override.yml`, `docker-compose.release.yml`,
  `Caddyfile`). The
  rule "code comments in French" does not apply to them. `tests/i18n-docs.spec.ts` fails on French prose
  in a Markdown document or in a template comment.

## Translations

The product is bilingual (French and English). The French catalogue values are the source; English follows.

- Catalogues: `apps/web/src/locales/{fr,en}/<namespace>.json` and
  `apps/portal/src/locales/{fr,en}/<namespace>.json`, one owner per namespace, registered in
  `apps/web/src/shared/i18n/resources.ts` (and `apps/portal/src/shared/i18n/resources.ts`). The API has
  `apps/api/src/i18n/{fr,en}/<file>.json`.
- Keys are fully qualified literals: `t("namespace:path.to.key")` on the front ends, `file.path.to.key` on
  the API. No key is built from a variable, so the guards can read it.
- Resolve at call time: no translation and no `Intl` formatter at module scope, or the language chosen at
  runtime is ignored.
- Interpolation is `{{name}}` in the web and portal catalogues, `{name}` (single brace) in the API ones.
- API errors carry an `i18nKey` in their body instead of a French message. The global filter
  `apps/api/src/i18n/i18n-http-exception.filter.ts` translates it into the language of the request.
- Server-side text that is bilingual by design (mail, PDF, legal templates) lives in `*.i18n.ts`
  dictionaries typed so that both languages are present.
- A French string that must stay in the source (a log line, a persisted value, a test fixture) gets an inline
  `// i18n-ignore: <reason>` marker on its line or on the line above. Always give the reason, reviewers read it; do not add
  exclusions to the scanner for it.

Guards (root project, run them with `pnpm exec vitest run --project root <file>`):

| Guard | What it fails on |
|-------|------------------|
| `tests/i18n-parity.spec.ts` | a key, placeholder or file present in one language and not the other |
| `tests/i18n-keys.spec.ts` | a literal key used in the code that no catalogue defines |
| `tests/i18n-hardcoded-french.spec.ts` | French text hardcoded in the UI, a server message or an API exception |
| `tests/i18n-docs.spec.ts` | French prose in a Markdown document or in a configuration template comment |

## Rules that are enforced

- Every tenant query goes through `forOrg(orgId)` from `@nolvi/db`. A new use of the raw
  client `basePrisma` needs a review (see `MODULES.md`).
- A package imports only what its Nx tags allow. Domain packages never import each other.
- Schema changes are migrations applied with `prisma migrate deploy`. `prisma db push` is never used.
- MCP tools and API endpoints never issue, send, sign, delete or transmit business documents (proposals,
  invoices, credit notes, contracts). Drafts only. Configuration and CRM data are not business documents:
  `DELETE /api/v1/webhooks/{id}` removes a webhook endpoint and `PATCH /api/v1/deals/{id}` edits a deal.
- No AI provider and no model is the default. Only a model on the public validated list is
  shown as "tested by the project".
- Never add a `Co-Authored-By` trailer or any AI attribution to a commit or a pull request.
- Never commit local tool configuration (for example `.claude/settings.local.json`): only
  `.claude/skills/` is versioned, and `tests/agent-ready.spec.ts` checks it.
- `ee/` is proprietary (see `ee/LICENSE`). Do not create, edit, move or delete files under `ee/`, and do not copy
  code between `ee/` and the free side, unless the maintainer asked for it explicitly in this task. Nothing outside
  `ee/` may import from `ee/`: `tests/ee-boundary.spec.ts` checks it. The free edition must build and pass its tests
  with `ee/` deleted (CI job `free-edition`).

## Tests

Run one project at a time and cap the workers. Do not run the whole workspace in one process:
the integration suites start many Testcontainers databases.

```bash
pnpm exec vitest run --root apps/api src/mcp --maxWorkers=3
pnpm exec vitest run --root packages/ai
pnpm exec vitest run --project root tests/module-contract.spec.ts tests/agent-ready.spec.ts
```

Each package's `CLAUDE.md` gives its exact command. After a run that used Testcontainers:

```bash
docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)
```
