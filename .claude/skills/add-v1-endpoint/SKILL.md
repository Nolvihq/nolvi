---
name: add-v1-endpoint
description: Use when adding or changing an endpoint of the public REST API (`/api/v1`) that partners call with an API key.
---

# Add an `/api/v1` endpoint

The public API is versioned, authenticated by an organization API key (`Bearer ksl_live_...`),
rate-limited per key and wrapped in a uniform envelope. Controllers live in `apps/api/src/v1/`
and call the same domain services as the web app. Read `MODULES.md` (section "Exposing a
module") first.

## When to use

- A new route under `/api/v1/...` (list, detail, create).
- A change to the shape of a public response (this is a contract: partners depend on it).

Do not use it for an AI assistant tool (use `add-mcp-tool`) or for a web-app route
(those use the session guard, not an API key).

## Steps

1. **Create the controller** `apps/api/src/v1/v1-<resource>.controller.ts`. Copy the
   decorator stack of `apps/api/src/v1/v1-projects.controller.ts` exactly:
   `@Controller("api/v1/<resource>")`, `@AllowAnonymous()` (the API key replaces the
   session), `@UseFilters(V1ExceptionFilter)`, `@UseGuards(ApiKeyGuard, ApiKeyThrottlerGuard)`
   in that order (the throttler reads the key hash that `ApiKeyGuard` sets), and `@Throttle(...)`
   driven by `API_RATE_LIMIT_PER_MIN`.
2. **Get the organization from the key only**: `@ApiOrg() orgId: string`
   (`apps/api/src/v1/decorators/api-org.decorator.ts`). Pass it to the domain service. Never
   accept an `orgId` in the path, query or body.
3. **Reuse the domain service** (inject it with an explicit `@Inject(Service)`). A detail
   route turns "not found" (including an object of another organization) into
   `throw new NotFoundException()`: always 404, never 403.
4. **Shape the response** with `ok(...)` and `paginated(...)` from `apps/api/src/v1/api-response.ts`.
   Lists use `PaginationDto` (`apps/api/src/v1/dto/pagination.dto.ts`: `page` from 1, `limit`
   at most 100). Strip anything internal from the response, for example the hourly rate
   that `toPublicProject` removes in `apps/api/src/v1/v1-projects.controller.ts`.
5. **Validate input with a class-validator DTO** (reuse the web DTO when the operation is the
   same, as `v1-deals.controller.ts` does with `CreateDealDto`). The global `ValidationPipe`
   whitelists fields, so a client cannot set a server-controlled field.
6. **Errors** go through `V1ExceptionFilter` (`apps/api/src/v1/v1-exception.filter.ts`), which
   emits `{ success: false, error: { code, message } }`. A 401 always says `Unauthorized`,
   whatever the cause (missing, unknown or revoked key).
7. **Register** the controller in the `controllers` array of `apps/api/src/v1/v1.module.ts`.
   Modules do not share providers: add every domain service the controller injects to the
   `providers` array of the same module (and its own dependencies).

## Checklist

- [ ] An end-to-end spec modelled on `apps/api/src/v1/v1-projects.spec.ts` (boots the app on a
      real PostgreSQL, creates an organization and a key, calls the route with `fetch`).
- [ ] No `Authorization` header gives 401 with the error envelope
      (see `apps/api/src/v1/v1-deals.spec.ts`).
- [ ] Cross-organization: a key of organization A never returns an object of organization B,
      and a detail request for it is 404.
- [ ] Limits: `limit=500` is rejected, and the rate limit answers 429 with `Retry-After`.
- [ ] Internal fields are absent from the response (assert with `not.toHaveProperty`).
- [ ] `pnpm exec vitest run --root apps/api src/v1 --maxWorkers=3`
- [ ] Remove leftover containers afterwards:
      `docker rm -f $(docker ps -aq --filter label=org.testcontainers=true)`

## Pitfalls

- Guard order matters: `ApiKeyGuard` first, then `ApiKeyThrottlerGuard`. Swapped, the rate
  limit buckets by IP address instead of by key.
- `ApiKeyGuard` looks the key up with the raw client (`basePrisma`) because the organization is
  what it resolves. Do not copy that pattern into a controller: use the service with `orgId`.
- Money is a `string` in responses, never a `number`.
- Never put an API key, a key hash or a token in a log line or an error message.
- Issuing, sending, signing and deleting are not exposed through the public API either.
- A response field, once published, is a promise to partners: add fields, do not rename or
  remove them.
