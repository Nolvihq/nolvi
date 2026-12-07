import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";

// WR-06 (revue 02.2) : la règle D8 (un fournisseur par organisation) tient aussi sous des créations simultanées
// (double clic, nouvelle tentative, deux owners). La vérification et la création sont sérialisées par un verrou
// consultatif Postgres par organisation (deux owners : la limite par utilisateur du plugin ne protège pas) : exactement un fournisseur est créé, les autres reçoivent 409 provider_exists.

const SSO_PATH = "/api/orgs/me/sso";
const PARALLEL_CREATES = 6;
// Retard posé avant l'enregistrement du plugin : élargit la fenêtre entre la vérification et la création, pour que la
// course soit reproduite à chaque exécution et non une fois sur deux.
const REGISTER_DELAY_MS = 250;
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

describe("e2e créations simultanées du fournisseur SSO d'une org (WR-06, D8)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let coOwner: SignedUp;
  let orgId: string;

  const create = (providerId: string, cookie: string) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        providerId,
        issuer: idp.issuer,
        clientId: idp.client.clientId,
        clientSecret: idp.client.clientSecret,
        domains: ["nolvi.test"],
        jitEnabled: false,
        jitRole: "viewer",
      }),
    });

  async function providerCount(): Promise<number> {
    const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "ssoProvider" WHERE "organizationId" = ${orgId}`;
    return rows[0].n;
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "concurrence-owner");
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM member WHERE "userId" = ${owner.userId} LIMIT 1`;
    orgId = rows[0].organizationId;
    await setActive(app, owner.cookie, orgId);
    // Second owner de la même org, posé par l'API serveur (hors interface) : sa limite « un fournisseur » du plugin est la sienne.
    coOwner = await signup(app, "concurrence-co-owner");
    await app.auth.api.addMember({
      body: { userId: coOwner.userId, organizationId: orgId, role: "owner" },
      headers: new Headers({ cookie: owner.cookie }),
    });
    await setActive(app, coOwner.cookie, orgId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("crée exactement un fournisseur, les autres créations simultanées répondent 409 provider_exists", async () => {
    const register = app.auth.api.registerSSOProvider.bind(app.auth.api);
    const slowRegister = vi.spyOn(app.auth.api, "registerSSOProvider").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, REGISTER_DELAY_MS));
      return register(...args);
    });
    const responses = await Promise.all(
      Array.from({ length: PARALLEL_CREATES }, (_, index) => create(`course-${index}`, index % 2 === 0 ? owner.cookie : coOwner.cookie)),
    );

    slowRegister.mockRestore();

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([201, ...Array<number>(PARALLEL_CREATES - 1).fill(409)]);
    for (const res of responses.filter((r) => r.status === 409)) {
      expect(((await res.json()) as { code: string }).code).toBe("provider_exists");
    }
    expect(await providerCount()).toBe(1);
  });
});
