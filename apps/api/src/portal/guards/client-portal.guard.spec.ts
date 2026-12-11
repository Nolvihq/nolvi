import { UnauthorizedException, type ExecutionContext } from "@nestjs/common";
import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientPortalGuard } from "./client-portal.guard";

// Garde du portail sans base ni Docker. Prouve que le repli Authorization: Bearer (réservé aux tests e2e)
// n'est jamais accepté hors NODE_ENV=test : seul le cookie HttpOnly portal_session authentifie en production.

const SECRET = "test-portal-secret-32chars-minimum-ok";

async function jwt(): Promise<string> {
  return new SignJWT({ role: "client", contactId: "contact-1", orgId: "org-1", scope: "client-portal" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(SECRET));
}

function contextFor(headers: { cookie?: string; authorization?: string }): {
  ctx: ExecutionContext;
  request: { headers: typeof headers; portalContact?: unknown };
} {
  const request: { headers: typeof headers; portalContact?: unknown } = { headers };
  const ctx = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  return { ctx, request };
}

describe("ClientPortalGuard — repli Bearer", () => {
  const guard = new ClientPortalGuard();

  beforeEach(() => {
    vi.stubEnv("PORTAL_JWT_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuse un JWT valide en Authorization: Bearer quand NODE_ENV=production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { ctx } = contextFor({ authorization: `Bearer ${await jwt()}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuse le Bearer quand NODE_ENV est absent (fermé par défaut)", async () => {
    vi.stubEnv("NODE_ENV", "");
    const { ctx } = contextFor({ authorization: `Bearer ${await jwt()}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("accepte le cookie portal_session en production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { ctx, request } = contextFor({ cookie: `portal_session=${await jwt()}` });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.portalContact).toEqual({ contactId: "contact-1", orgId: "org-1" });
  });

  it("accepte le Bearer en NODE_ENV=test (les specs e2e s'en servent)", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const { ctx } = contextFor({ authorization: `Bearer ${await jwt()}` });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it("refuse un Bearer invalide en NODE_ENV=test", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const { ctx } = contextFor({ authorization: "Bearer pas-un-jwt" });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("donne la priorité au cookie sur le Bearer en NODE_ENV=test", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const { ctx } = contextFor({ cookie: "portal_session=cookie-invalide", authorization: `Bearer ${await jwt()}` });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
