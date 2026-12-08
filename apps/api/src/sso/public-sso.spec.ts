import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PublicSsoConfigDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { registerTestProvider } from "../test-helpers/sso-flow";

// e2e GET /api/public/sso (plan 02.2-05, D5, T-02.2-26) : anonyme, limité à 30 par minute, ne révèle un identifiant de
// fournisseur que lorsqu'il n'y en a qu'un sur l'instance. Boot propre : l'instance démarre sans fournisseur.

const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;
const THROTTLE_LIMIT = 30;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

describe("e2e GET /api/public/sso : disponibilité du SSO pour l'écran de connexion", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let requestCount = 0;

  // Sans cookie : la route est publique. Chaque appel compte pour la limite de débit.
  async function getPublic(): Promise<Response> {
    requestCount += 1;
    return fetch(`${app.baseUrl}/api/public/sso`);
  }

  async function register(owner: SignedUp, providerId: string, domainVerified = true): Promise<void> {
    await registerTestProvider(app, owner.cookie, {
      idp,
      providerId,
      organizationId: await orgIdOf(app, owner.userId),
      domains: ["nolvi.test"],
      domainVerified,
    });
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("sans fournisseur sur l'instance : { available: false }, sans providerId", async () => {
    const res = await getPublic();

    expect(res.status).toBe(200);
    const body = (await res.json()) as PublicSsoConfigDto;
    expect(body).toEqual({ available: false });
    expect("providerId" in body).toBe(false);
  });

  // WR-02 (D9) : un fournisseur non prouvé refuse tout le monde, la page de connexion ne le propose pas.
  it("avec un seul fournisseur non prouvé : { available: false }, sans providerId", async () => {
    await register(await signup(app, "pub-owner-pending"), "pub-pending", false);

    const res = await getPublic();

    expect(res.status).toBe(200);
    const body = (await res.json()) as PublicSsoConfigDto;
    expect(body).toEqual({ available: false });
    expect("providerId" in body).toBe(false);
  });

  it("avec un seul fournisseur prouvé, l'autre non prouvé : { available: true, providerId } du prouvé", async () => {
    await register(await signup(app, "pub-owner-pending-2"), "pub-pending-2", false);
    await register(await signup(app, "pub-owner-a"), "pub-a");

    const res = await getPublic();

    expect(res.status).toBe(200);
    expect((await res.json()) as PublicSsoConfigDto).toEqual({ available: true, providerId: "pub-a" });
  });

  it("avec deux fournisseurs : { available: true } sans providerId, la page demande l'identifiant (D5)", async () => {
    await register(await signup(app, "pub-owner-b"), "pub-b");

    const res = await getPublic();

    expect(res.status).toBe(200);
    const body = (await res.json()) as PublicSsoConfigDto;
    expect(body).toEqual({ available: true });
    expect("providerId" in body).toBe(false);
  });

  it("répond 429 à la 31e requête de la minute", async () => {
    while (requestCount < THROTTLE_LIMIT) expect((await getPublic()).status).toBe(200);

    const refused = await getPublic();

    expect(refused.status).toBe(429);
  });
});
