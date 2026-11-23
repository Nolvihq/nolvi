# Kessel: guide for coding agents

Kessel is the open-source OS for agencies and freelancers (self-hostable): CRM, proposals,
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

## Rules that are enforced

- Every tenant query goes through `forOrg(orgId)` from `@kessel/db`. A new use of the raw
  client `basePrisma` needs a review (see `MODULES.md`).
- A package imports only what its Nx tags allow. Domain packages never import each other.
- Schema changes are migrations applied with `prisma migrate deploy`. `prisma db push` is never used.
- MCP tools and API endpoints never issue, send, sign, delete or transmit. Drafts only.
- No AI provider and no model is the default. Only a model on the public validated list is
  shown as "tested by the project".
- Never add a `Co-Authored-By` trailer or any AI attribution to a commit or a pull request.
- Never commit local tool configuration (for example `.claude/settings.local.json`): only
  `.claude/skills/` is versioned, and `tests/agent-ready.spec.ts` checks it.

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
