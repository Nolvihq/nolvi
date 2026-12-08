import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, markProviderDomainVerified, ssoSignIn } from "../test-helpers/sso-flow";

// D10 (M1, revue 02.2) : sur un fournisseur dont le propriétaire n'a pas coché « faire confiance à l'email de l'IdP »,
// la liaison d'un membre (D2) et la création à la volée (D3) exigent `email_verified === true` dans l'id_token. Cochée,
// l'email de l'IdP est accepté tel quel. Parcours complet contre le faux fournisseur, Postgres réel, fournisseur créé
// par l'API du propriétaire (POST /api/orgs/me/sso), jamais par un raccourci serveur.

const PROVIDER_ID = "verif";
const DOMAIN = "nolvi.test";
const SSO_PATH = "/api/orgs/me/sso";
const REFUSED_CODE = "sso_refused";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

async function countUsers(app: TestApp, email: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE email = ${email}`;
  return rows[0].n;
}

async function ssoAccountCount(app: TestApp, userId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM account WHERE "userId" = ${userId} AND "providerId" = ${PROVIDER_ID}`;
  return rows[0].n;
}

function freshEmail(label: string): string {
  return `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
}

function redirectParams(location: string): URLSearchParams {
  return new URL(location, "http://localhost").searchParams;
}

describe("e2e SSO : email_verified de l'IdP exigé sauf fournisseur de confiance (D10, M1)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let orgA: string;
  const warnings = vi.spyOn(console, "warn");

  const ownerFetch = (method: string, body: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method,
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify(body),
    });

  async function configure(config: { jitEnabled?: boolean; trustIdpEmail?: boolean }): Promise<void> {
    const res = await ownerFetch("PATCH", config);
    expect(res.status).toBe(200);
  }

  function loggedLines(): string {
    return warnings.mock.calls.map((call) => call.map(String).join(" ")).join("\n");
  }

  function expectGenericRefusal(location: string, cookie: string): void {
    const params = redirectParams(location);
    expect(location).toContain("/login?sso=failed");
    expect(params.get("error")).toBe(REFUSED_CODE);
    expect(params.has("error_description")).toBe(false);
    expect(location).not.toContain("sso_email_unverified");
    expect(cookie).toBe("");
  }

  async function soleMember(label: string): Promise<SignedUp> {
    const member = await signup(app, label);
    await addSoleMember(app, owner.cookie, orgA, member.userId, "member");
    return member;
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "verif-owner");
    orgA = await orgIdOf(app, owner.userId);
    await setActive(app, owner.cookie, orgA);
    // Sans trustIdpEmail : le fournisseur n'est pas de confiance (défaut).
    const created = await ownerFetch("POST", {
      providerId: PROVIDER_ID,
      issuer: idp.issuer,
      clientId: idp.client.clientId,
      clientSecret: idp.client.clientSecret,
      domains: [DOMAIN],
      jitEnabled: false,
      jitRole: "viewer",
    });
    expect(created.status).toBe(201);
    // D9 : le sujet de cette spec est email_verified, pas la preuve de domaine.
    await markProviderDomainVerified(app, PROVIDER_ID);
  }, BOOT_TIMEOUT_MS);

  afterEach(() => {
    warnings.mockClear();
  });

  afterAll(async () => {
    warnings.mockRestore();
    await app?.stop();
    await idp?.stop();
  });

  describe("fournisseur de confiance non cochée (défaut)", () => {
    it("refuse un membre dont l'IdP dit email_verified false : code unique, ni session ni compte lié, raison au journal sans email ni sub", async () => {
      const member = await soleMember("verif-false");
      idp.setUser({ sub: "idp-verif-false", email: member.email, name: "Membre", email_verified: false });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expectGenericRefusal(result.location, result.cookie);
      expect(await ssoAccountCount(app, member.userId)).toBe(0);
      expect(await countUsers(app, member.email)).toBe(1);
      expect(loggedLines()).toContain("sso_email_unverified");
      expect(loggedLines()).not.toContain(member.email);
      expect(loggedLines()).not.toContain("idp-verif-false");
    });

    it("lie le même membre quand l'IdP dit email_verified true", async () => {
      const member = await soleMember("verif-true");
      idp.setUser({ sub: "idp-verif-true", email: member.email, name: "Membre", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
      expect(await ssoAccountCount(app, member.userId)).toBe(1);
    });

    it("refuse un inconnu dont l'IdP dit email_verified false, même avec la création à la volée ouverte : aucun utilisateur créé", async () => {
      await configure({ jitEnabled: true });
      const email = freshEmail("verif-jit-false");
      idp.setUser({ sub: "idp-verif-jit-false", email, name: "Inconnu", email_verified: false });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expectGenericRefusal(result.location, result.cookie);
      expect(await countUsers(app, email)).toBe(0);
      expect(loggedLines()).toContain("sso_email_unverified");
    });

    it("crée un inconnu quand l'IdP dit email_verified true et la création à la volée est ouverte", async () => {
      const email = freshEmail("verif-jit-true");
      idp.setUser({ sub: "idp-verif-jit-true", email, name: "Inconnu", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).not.toContain("sso=failed");
      expect(await countUsers(app, email)).toBe(1);
    });
  });

  describe("fournisseur de confiance cochée par le propriétaire", () => {
    it("lie un membre dont l'IdP dit email_verified false, après PATCH { trustIdpEmail: true }", async () => {
      const member = await soleMember("verif-trusted");
      idp.setUser({ sub: "idp-verif-trusted", email: member.email, name: "Membre", email_verified: false });
      await configure({ trustIdpEmail: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
      expect(await ssoAccountCount(app, member.userId)).toBe(1);
    });
  });

  describe("revendication email_verified absente de l'id_token", () => {
    it("refuse un membre sur un fournisseur redevenu sans confiance : seule la revendication à true compte", async () => {
      await configure({ trustIdpEmail: false });
      const member = await soleMember("verif-absent");
      idp.setUser({ sub: "idp-verif-absent", email: member.email, name: "Membre", email_verified: null });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expectGenericRefusal(result.location, result.cookie);
      expect(await ssoAccountCount(app, member.userId)).toBe(0);
      expect(loggedLines()).toContain("sso_email_unverified");
    });
  });
});
