import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SsoProviderDto, SsoSettingsDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";

// e2e de la configuration du fournisseur SSO par l'owner (plan 02.2-05, SSO-01, D1 D5 D6 D8) : vrai Postgres, vrai
// plugin, faux fournisseur d'identité en boucle locale lancé AVANT le boot (son origine est de confiance). Un seul
// bootTestApp pour la spec (options Better Auth figées à l'import).

const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;
const SSO_PATH = "/api/orgs/me/sso";

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

interface ProviderRow {
  organizationId: string | null;
  oidcConfig: string;
}

async function providerRow(app: TestApp, providerId: string): Promise<ProviderRow | null> {
  const rows = await app.basePrisma.$queryRaw<ProviderRow[]>`
    SELECT "organizationId", "oidcConfig" FROM "ssoProvider" WHERE "providerId" = ${providerId}`;
  return rows[0] ?? null;
}

describe("e2e /api/orgs/me/sso : création et lecture du fournisseur par l'owner", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let orgA: string;

  const get = (cookie: string) => fetch(`${app.baseUrl}${SSO_PATH}`, { headers: { cookie } });
  const post = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      providerId: "acme",
      issuer: idp.issuer,
      clientId: idp.client.clientId,
      clientSecret: idp.client.clientSecret,
      domains: ["nolvi.test"],
      jitEnabled: false,
      jitRole: "viewer",
      ...overrides,
    };
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "sso-prov-owner");
    orgA = await orgIdOf(app, owner.userId);
    await setActive(app, owner.cookie, orgA);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("répond { provider: null } avant toute création", async () => {
    const res = await get(owner.cookie);

    expect(res.status).toBe(200);
    expect((await res.json()) as SsoSettingsDto).toEqual({ provider: null });
  });

  it("crée le fournisseur de l'org (201) sans jamais renvoyer le secret, et le relit à l'identique", async () => {
    // @nolvi/auth lit DATABASE_URL à l'import : import dynamique, après le boot du harnais.
    const { ssoRedirectUri } = await import("@nolvi/auth");
    const created = await post(owner.cookie, validBody());
    const createdText = await created.text();

    expect(created.status).toBe(201);
    const dto = JSON.parse(createdText) as SsoProviderDto;
    expect(dto).toEqual({
      providerId: "acme",
      issuer: idp.issuer,
      domains: ["nolvi.test"],
      clientIdLastFour: idp.client.clientId.slice(-4),
      jitEnabled: false,
      jitRole: "viewer",
      redirectURI: ssoRedirectUri("acme"),
    });

    const read = await get(owner.cookie);
    const readText = await read.text();
    expect(read.status).toBe(200);
    expect(JSON.parse(readText) as SsoSettingsDto).toEqual({ provider: dto });

    for (const text of [createdText, readText]) {
      expect(text).not.toContain(idp.client.clientSecret);
      expect(text).not.toContain("clientSecret");
    }
  });

  it("enregistre le fournisseur sur l'org de la session, PKCE forcé et scopes openid email profile (D1)", async () => {
    const row = await providerRow(app, "acme");

    expect(row?.organizationId).toBe(orgA);
    const config = JSON.parse(row?.oidcConfig ?? "{}") as { pkce?: boolean; scopes?: string[] };
    expect(config.pkce).toBe(true);
    expect(config.scopes).toEqual(["openid", "email", "profile"]);
  });
});
