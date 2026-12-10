import { HttpException } from "@nestjs/common";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DashboardThrottlerGuard } from "./dashboard-throttler.guard";

// Limite de débit du dashboard (audit 2026-12-10) : un seul compteur par utilisateur connecté, toutes routes
// confondues. Sans base : le contexte HTTP est simulé, le stockage du throttler est celui du module.

const PUBLIC_ROUTE_KEY = "PUBLIC";

function contextFor(options: { userId?: string; isPublic?: boolean; handler?: () => void; ip?: string }): ExecutionContext {
  const handler = options.handler ?? (() => undefined);
  if (options.isPublic) Reflect.defineMetadata(PUBLIC_ROUTE_KEY, true, handler);
  const req = { ip: options.ip ?? "203.0.113.5", session: options.userId ? { user: { id: options.userId } } : null, headers: {} };
  const res = { header: () => res, setHeader: () => res };
  return {
    getType: () => "http",
    getHandler: () => handler,
    getClass: () => class TestController {},
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
}

async function build(limit: string | undefined): Promise<DashboardThrottlerGuard> {
  if (limit === undefined) delete process.env.DASHBOARD_RATE_LIMIT_PER_MIN;
  else process.env.DASHBOARD_RATE_LIMIT_PER_MIN = limit;
  const module = await Test.createTestingModule({
    imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 20 }])],
    providers: [DashboardThrottlerGuard, Reflector],
  }).compile();
  const guard = module.get(DashboardThrottlerGuard);
  await guard.onModuleInit();
  return guard;
}

describe("DashboardThrottlerGuard", () => {
  const saved = process.env.DASHBOARD_RATE_LIMIT_PER_MIN;

  beforeEach(() => {
    delete process.env.DASHBOARD_RATE_LIMIT_PER_MIN;
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.DASHBOARD_RATE_LIMIT_PER_MIN;
    else process.env.DASHBOARD_RATE_LIMIT_PER_MIN = saved;
  });

  it("répond 429 à la requête qui dépasse la limite, toutes routes confondues", async () => {
    const guard = await build("3");

    for (let i = 0; i < 3; i += 1) {
      // Une route différente à chaque appel : le compteur est celui de l'utilisateur, pas celui de la route.
      await expect(guard.canActivate(contextFor({ userId: "u1", handler: () => undefined }))).resolves.toBe(true);
    }
    const blocked = guard.canActivate(contextFor({ userId: "u1", handler: () => undefined }));

    await expect(blocked).rejects.toBeInstanceOf(HttpException);
    await expect(blocked).rejects.toMatchObject({ status: 429 });
  });

  it("compte chaque utilisateur à part", async () => {
    const guard = await build("1");

    await expect(guard.canActivate(contextFor({ userId: "u1" }))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor({ userId: "u2" }))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor({ userId: "u1" }))).rejects.toMatchObject({ status: 429 });
  });

  it("ne limite pas une route publique ni une requête sans session (elles ont leur propre limite)", async () => {
    const guard = await build("1");

    for (let i = 0; i < 5; i += 1) {
      await expect(guard.canActivate(contextFor({ userId: "u1", isPublic: true }))).resolves.toBe(true);
      await expect(guard.canActivate(contextFor({}))).resolves.toBe(true);
    }
  });

  it("garde une limite large par défaut (600 par minute)", async () => {
    const guard = await build(undefined);

    for (let i = 0; i < 600; i += 1) {
      await expect(guard.canActivate(contextFor({ userId: "u1" }))).resolves.toBe(true);
    }
    await expect(guard.canActivate(contextFor({ userId: "u1" }))).rejects.toMatchObject({ status: 429 });
  });
});
