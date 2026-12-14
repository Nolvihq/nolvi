---
name: add-v1-endpoint
description: Use when adding or changing an endpoint of the public REST API (`/api/v1`) that partners call with an API key.
---

# Add an `/api/v1` endpoint

The public API is versioned, authenticated by an organization API key (`Bearer nolvi_live_...`),
rate-limited per key and wrapped in a uniform envelope. Controllers live in `apps/api/src/v1/`
and call the same domain services as the web app. Read `MODULES.md` (section "Exposing a
module") first.

## When to use

- A new route under `/api/v1/...` (list, detail, create, update).
- A change to the shape of a public response (this is a contract: partners depend on it).

Do not use it for an AI assistant tool (use `add-mcp-tool`) or for a web-app route
(those use the session guard, not an API key).

## Steps

1. **Create the controller** `apps/api/src/v1/v1-<resource>.controller.ts` and decorate it
   with `@V1Controller("<resource>")` (`apps/api/src/v1/decorators/v1-controller.decorator.ts`),
   like `apps/api/src/v1/v1-projects.controller.ts`. It applies `@Controller("api/v1/<resource>")`,
   `@AllowAnonymous()` (the API key replaces the session), `@UseFilters(V1ExceptionFilter)`,
   `@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)` in that order (the throttler reads the key
   hash that `ApiKeyGuard` sets), and `@Throttle(...)` driven by `API_RATE_LIMIT_PER_MIN`.
   Do not rebuild that stack by hand.
2. **Get the organization from the key only**: `@ApiOrg() orgId: string`
   (`apps/api/src/v1/decorators/api-org.decorator.ts`). Pass it to the domain service. Never
   accept an `orgId` in the path, query or body.
3. **Reuse the domain service** (inject it with an explicit `@Inject(Service)`). A detail
   route turns "not found" (including an object of another organization) into
   `throw new NotFoundException()`: always 404, never 403.
4. **Shape the response** with `ok(...)` and `paginated(...)` from `apps/api/src/v1/api-response.ts`.
   Lists use `PaginationDto` (`apps/api/src/v1/dto/pagination.dto.ts`: `page` from 1, `limit`
   at most 100). Strip anything internal from the response, for example the hourly rate
   that `toPublicProject` removes in `apps/api/src/v1/v1-projects.controller.ts`. The response
   shape is a public contract and is described in the OpenAPI document (step 8).
5. **Validate input with a class-validator DTO** (reuse the web DTO when the operation is the
   same, as `v1-deals.controller.ts` does with `CreateDealDto`). The global `ValidationPipe`
   whitelists fields, so a client cannot set a server-controlled field.
6. **Errors** go through `V1ExceptionFilter` (`apps/api/src/v1/v1-exception.filter.ts`), which
   emits `{ success: false, error: { code, message } }`. A 401 always says `Unauthorized`,
   whatever the cause (missing, unknown or revoked key).
7. **Register** the controller. When it only needs services that `V1Module` provides, add it to
   the `controllers` array of `apps/api/src/v1/v1.module.ts` and add every domain service it injects
   to the `providers` array of the same module (and its own dependencies). Modules do not share
   providers. When it needs a service that `AppModule` provides flat (invoices, time tracking),
   add the class to `V1_APP_CONTROLLERS` in `apps/api/src/v1/v1-app.controllers.ts` instead:
   `AppModule` spreads that list into its own `controllers`, where those services are visible.
   The two guards still resolve across modules.
8. **Describe the route in `docs/api/openapi.v1.json`**: path, method, `operationId`, Bearer
   security, the envelope of the success response and the error responses. `apps/api/src/v1/openapi-parity.spec.ts`
   reads the routes of the booted app and fails until the new route and its response shape are
   documented (and fails for a documented route that does not exist). `tests/openapi-spec.spec.ts`
   checks the structure of the document.
9. **Apply the role of the key's creator on every route.** A key outlives the person who made it, so the
   role is read again on every call. Every handler starts with
   `requireApiKeyCreator(orgId, creatorUserId, { allowLegacy, allowViewer })` from
   `apps/api/src/v1/api-key-principal.ts`, with the creator id read by `@ApiKeyUser()`, before it reads or
   writes anything. An owner or a member passes, a former member always gets 403, a viewer passes only where
   `allowViewer` is true and a legacy key without a creator passes only where `allowLegacy` is true. Reads pass
   both options as true, writes pass both as false. Both options are mandatory: each route states whether it
   reads or writes. Add the route to the table of `apps/api/src/v1/v1-creator-guard.spec.ts`. See
   `apps/api/src/v1/v1-time-entries.controller.ts` for a read and a write.

## Checklist

- [ ] An end-to-end spec modelled on `apps/api/src/v1/v1-projects.spec.ts` (boots the app on a
      real PostgreSQL, creates an organization and a key, calls the route with `fetch`).
- [ ] No `Authorization` header gives 401 with the error envelope
      (see `apps/api/src/v1/v1-deals.spec.ts`).
- [ ] Cross-organization: a key of organization A never returns an object of organization B,
      and a detail request for it is 404.
- [ ] Limits: `limit=500` is rejected, and the rate limit answers 429 with `Retry-After`.
- [ ] The route is in `docs/api/openapi.v1.json` and `apps/api/src/v1/openapi-parity.spec.ts` passes.
- [ ] The route is in the table of `apps/api/src/v1/v1-creator-guard.spec.ts` and of
      `apps/api/src/v1/v1-creator-matrix.spec.ts`: a former member gets 403, a viewer and a legacy key are
      refused on a write and allowed on a read.
- [ ] Internal fields are absent from the response (assert with `not.toHaveProperty`).
- [ ] `pnpm exec vitest run --root apps/api src/v1 --maxWorkers=3` and
      `pnpm exec vitest run --project root tests/openapi-spec.spec.ts`
- [ ] Remove leftover containers afterwards:
      `docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)`

## Pitfalls

- Guard order matters: `ApiKeyGuard` first, then `ApiKeyThrottlerGuard`. Swapped, the rate
  limit buckets by IP address instead of by key.
- `ApiKeyGuard` looks the key up with the raw client (`basePrisma`) because the organization is
  what it resolves. Do not copy that pattern into a controller: use the service with `orgId`.
- Money is a `string` in responses, never a `number`.
- Never put an API key, a key hash or a token in a log line or an error message.
- Issuing, sending, signing, deleting and transmitting business documents (proposals, invoices,
  credit notes, contracts) are not exposed through the public API either. Two routes are the named
  exceptions, because they act on configuration and CRM data: `DELETE /api/v1/webhooks/{id}` and
  `PATCH /api/v1/deals/{id}`.
- A response field, once published, is a promise to partners: add fields, do not rename or
  remove them.
