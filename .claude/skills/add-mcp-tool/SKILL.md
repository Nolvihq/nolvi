---
name: add-mcp-tool
description: Use when adding or changing a tool of the Nolvi MCP server (`/mcp`), the surface an AI assistant uses to read Nolvi data and prepare drafts.
---

# Add an MCP tool

Nolvi exposes a small, reviewed set of tools to AI assistants. A tool is a thin wrapper
over an existing domain service: it adds no business rule of its own. Read `MODULES.md`
(section "Exposing a module") first; this skill is the step-by-step version.

## When to use

- A new read tool (list or get one resource) or a new draft-writing tool.
- Changing the input, output or annotations of an existing tool.

Do not use it for a REST endpoint (use `add-v1-endpoint`) or for a new business rule
(that belongs in a domain service under `packages/*`, see `add-module`).

## Hard limits (not negotiable)

- Tools read data and create or edit **drafts** only. Never add a tool that issues,
  sends, signs, deletes, cancels or transmits anything (to a client, to an accounting
  platform, to a payment provider). Those actions stay in the Nolvi UI.
- No tool input carries an organization id. The organization comes from the principal
  (the authenticated connection or API key) only.
- Tool names, titles and descriptions must not contain the verbs `issue`, `send`, `sign`, `delete`,
  `cancel`, `transmit` (or their French equivalents). `tool-surface.spec.ts` checks all three,
  in both languages.

## Steps

1. **Pick the group file** under `apps/api/src/mcp/tools/`. Read tools live in
   `read-proposals.ts`, `read-projects.ts`, `read-invoices.ts`, `read-time.ts`,
   `read-catalog.ts`. Write tools live in `write-proposals.ts` and `write-time-invoices.ts`.
   Add to the matching file, or create `read-<resource>.ts` / `write-<resource>.ts` with
   one `register...Tools(server, ctx, principal, i18n)` function.
2. **Register the tool** with `server.registerTool(name, { title, description, inputSchema, annotations }, handler)`.
   - `title: i18n.t("tools.<name>.display_title")` and `description: i18n.t("tools.<name>.description")`,
     with literal keys (no key built from a variable). Add both to `apps/api/src/i18n/fr/mcp.json`
     (French is the source) and `apps/api/src/i18n/en/mcp.json`. The key is `display_title`, not
     `title`, because two tools already have an input parameter whose description lives under
     `tools.<name>.title`. Take a look at `registerInvoiceReadTools` in `apps/api/src/mcp/tools/read-invoices.ts`.
   - Input descriptions come from the catalogue too, for example `i18n.t("inputs.page")`.
   - `inputSchema` is a `z.object` from zod. Every property, including nested ones, has a
     `.describe(...)`: the model reads nothing else.
   - Annotations: `READ_TOOL_ANNOTATIONS` for a read tool, `WRITE_TOOL_ANNOTATIONS` for a
     write tool (both from `apps/api/src/mcp/run-tool.ts`). Never hand-write the object.
3. **Wrap the body in `runTool(i18n, principal, name, fn, opts)`** (`apps/api/src/mcp/run-tool.ts`).
   It does access control, output sanitising, size bounds, error mapping and logging. The `i18n`
   service comes first because the refusals and the truncation notice are translated by it.
   - Write tool: pass `{ write: true, audit: ctx.audit, targetOf }` so a role check runs
     first and one audit row is written per call (`targetOf` returns the id of the object
     created or changed, never any content).
   - Expected refusals: `throw new McpToolError(key)` where the key is a message of the `errors`
     section of the mcp catalogue (for example `errors.invalid_date`). Use `MCP_NOT_FOUND_MESSAGE`
     for an unknown, malformed or foreign id (one message for all three, so ids cannot be probed).
     Texts a tool returns on success ("draft created") live in the `messages` section of the same
     catalogue.
4. **Reproduce the guards of the web controller.** The domain services do not carry the
   checks that protect the UI. Open the controller that serves the same operation and
   repeat what it does: role restrictions (for example owner-only data, as in
   `apps/api/src/mcp/tools/read-time.ts`), client-in-org checks (`ctx.invoiceLegalGuard.assertClientInOrg`
   in `apps/api/src/mcp/tools/write-time-invoices.ts`), field filtering for non-owners
   (`forRole` in `apps/api/src/mcp/tools/read-projects.ts`), and the "still a draft" rule.
5. **Validate with the existing DTO.** Call `validateDto(ThatDto, input)` from
   `apps/api/src/mcp/validate-dto.ts` with the same class-validator DTO the web controller
   uses. Do not copy validation rules into the tool. Unknown keys are dropped, so the
   assistant cannot set `orgId`, a status or a price snapshot.
6. **Call the service through `McpToolContext`** (`apps/api/src/mcp/mcp-tool-context.ts`),
   always with `principal.orgId`. If you need a service that is not in the context, add it
   there once (an explicit `@Inject`), not in each tool.
7. **Page and bound list output** with `paginate` and `MCP_PAGE_SIZE` from
   `apps/api/src/mcp/tool-output.ts`. Text typed by third parties comes back as data: the
   server already says so in `MCP_SERVER_INSTRUCTIONS`.
8. **Register the group** in `apps/api/src/mcp/mcp-server.factory.ts` (`McpServerFactory.create`)
   if you created a new `register...Tools` function. A tool without `readOnlyHint: true`
   is hidden from read-only connections automatically.
9. **Update the reviewed surface** in `apps/api/src/mcp/tool-surface.spec.ts`: add the tool to
   `REVIEWED_TOOLS` (and to `WRITE_TOOLS` for a write tool) and fix the counts asserted in
   the test titles. This is the human review gate: the spec fails until you do it.

## Checklist

- [ ] A spec next to the others in `apps/api/src/mcp/` (model it on `apps/api/src/mcp/read-tools.spec.ts`
      for reads or `apps/api/src/mcp/write-tools.spec.ts` for writes). It runs on a real
      PostgreSQL and calls the tool through the HTTP helpers in `apps/api/src/test-helpers/mcp-client.ts`.
- [ ] Cross-organization negative test: a key of organization B asks for an object of
      organization A and receives the not-found message, never a refusal that confirms it exists.
- [ ] Role tests: a `viewer` connection does not list the tool and a direct call is refused
      and audited (writes); a non-owner does not see owner-only fields.
- [ ] The title and the description exist in both catalogues (`apps/api/src/i18n/fr/mcp.json` and
      `apps/api/src/i18n/en/mcp.json`) and `apps/api/src/mcp/tool-surface.spec.ts` passes: it checks
      that every tool has a title, distinct from its neighbours and not a raw key.
- [ ] For a write tool: the audit row exists, holds the target id and no content, and a
      read-only connection is refused with `REFUSED_SCOPE`.
- [ ] `pnpm exec vitest run --root apps/api src/mcp --maxWorkers=3`
- [ ] Remove leftover containers afterwards:
      `docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)`

## Pitfalls

- A tool that forgets `runTool` skips the access control, the size bound and the audit.
- Messages returned to the model come from the mcp catalogue, in the language of the connection
  (French or English), and carry no internal detail (no stack, no SQL, no id of another
  organization). Never hardcode French text in a tool.
- `idempotentHint` is `false` for writes: a retry creates a second draft.
- A write tool must never be reachable by a read-only connection: do not give a write tool
  `readOnlyHint: true`.
- Do not put a model name, a provider name or a secret in a description or a message.
- Listing tools is per request: the server is built fresh for each call, with the principal
  in a closure. Never keep per-connection state in module scope.
