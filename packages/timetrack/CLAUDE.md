# @kessel/timetrack

## Purpose

Time tracking: time entries with an atomic snapshot of the hourly rate, the persisted timer,
and the read-only lock on billed entries. Nx tags: `type:domain`, `scope:timetrack`.

## Allowed dependencies

- `@kessel/shared` (timetrack, timer and time-grid contracts), `@kessel/db` (`forOrg`).
- Runtime library: `@nestjs/common`.
- No other domain package.

## Entry points

`src/index.ts` exports `TimetrackService`, `TimerService` and the `TIMETRACK_MODULE` marker.

## Org isolation notes

`TimeEntry` and `TimerSession` are scoped models: every query goes through `forOrg(orgId)`,
including inside transactions (`createWithin`). Role rules (who may read another member's
entries) are applied by the controllers in `apps/api`, not here.

## How to test

```bash
pnpm exec vitest run --root packages/timetrack
```

Integration specs on a real PostgreSQL (Testcontainers, first start 30 to 60 seconds). Purge the
containers afterwards (see `MODULES.md`). API-level specs: `apps/api/src/time-entries` and `apps/api/src/timer`.

## Gotchas

- The project's hourly rate is copied onto the entry when it is created, as a decimal, never through
  `Number()`. A later rate change never rewrites history.
- A billed entry (`invoicedAt` set) is read-only: the guard is a conditional `updateMany` or
  `deleteMany` with `invoicedAt: null`. Do not add a write path that bypasses it.
- `src/write-payloads.typecheck.ts` is a compile-time check, not a spec; `tsc` runs it.
