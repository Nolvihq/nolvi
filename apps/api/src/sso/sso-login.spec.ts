import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, signIn, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { registerTestProvider, ssoSignIn, type SsoSignInResult } from "../test-helpers/sso-flow";

// e2e de la connexion SSO OIDC (plan 02.2-03, D1 D2 D3) : vrai flux de redirections contre un faux fournisseur
// d'identité en boucle locale, sur Postgres réel. Un seul bootTestApp pour la spec (options Better Auth figées à l'import).

const PROVIDER_ID = "acme-sso";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";

async function activeOrgId(app: TestApp, cookie: string): Promise<string | null> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session: { activeOrganizationId: string | null } };
  return body.session.activeOrganizationId;
}

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

async function memberRows(app: TestApp, userId: string): Promise<{ organizationId: string; role: string }[]> {
  return app.basePrisma.$queryRaw<{ organizationId: string; role: string }[]>`
    SELECT "organizationId", role FROM member WHERE "userId" = ${userId} ORDER BY "organizationId"`;
}

async function accountProviders(app: TestApp, userId: string): Promise<string[]> {
  const rows = await app.basePrisma.$queryRaw<{ providerId: string }[]>`
    SELECT "providerId" FROM account WHERE "userId" = ${userId} ORDER BY "providerId"`;
  return rows.map((r) => r.providerId);
}

async function countUsers(app: TestApp, email: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "user" WHERE email = ${email}`;
  return rows[0].n;
}

describe("e2e connexion SSO OIDC", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let orgA: string;

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "sso-owner");
    orgA = await orgIdOf(app, owner.userId);
  });

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  describe("membre existant (D2)", () => {
    let member: SignedUp;
    let personalOrg: string;
    let membershipsBefore: { organizationId: string; role: string }[];
    let redirectURI: string;
    let result: SsoSignInResult;

    beforeAll(async () => {
      member = await signup(app, "sso-member");
      personalOrg = await orgIdOf(app, member.userId);
      await addMember(app, owner.cookie, orgA, member.userId, "member");
      membershipsBefore = await memberRows(app, member.userId);

      const registered = await registerTestProvider(app, owner.cookie, {
        idp,
        providerId: PROVIDER_ID,
        organizationId: orgA,
        domains: ["nolvi.test"],
      });
      redirectURI = registered.redirectURI;

      idp.setUser({ sub: "idp-sub-member", email: member.email, name: "Membre SSO", email_verified: false });
      result = await ssoSignIn(app, { providerId: PROVIDER_ID });
    });

    it("renvoie l'URI de retour attendue (A4)", () => {
      expect(redirectURI).toBe("http://localhost/api/auth/sso/callback/acme-sso");
    });

    it("ouvre une session et ne finit pas sur l'URL d'erreur", () => {
      expect(result.status).toBe(302);
      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
    });

    it("active l'organisation du fournisseur, pas l'org personnelle la plus ancienne", async () => {
      expect(personalOrg).not.toBe(orgA);
      expect(await activeOrgId(app, result.cookie)).toBe(orgA);
    });

    it("ne crée aucun doublon : un utilisateur, un compte par fournisseur, mêmes adhésions", async () => {
      expect(await countUsers(app, member.email)).toBe(1);
      expect(await accountProviders(app, member.userId)).toEqual(["acme-sso", "credential"]);
      expect(await memberRows(app, member.userId)).toEqual(membershipsBefore);
    });

    it("se reconnecte une seconde fois sans doublon : le compte déjà lié passe encore par la résolution (A2)", async () => {
      const again = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(again.location).not.toContain("sso=failed");
      expect(await activeOrgId(app, again.cookie)).toBe(orgA);
      expect(await countUsers(app, member.email)).toBe(1);
      expect(await accountProviders(app, member.userId)).toEqual(["acme-sso", "credential"]);
    });

    it("garde la connexion par mot de passe (SSO-03)", async () => {
      const cookie = await signIn(app, member.email, member.password);
      expect(cookie).not.toBe("");
    });

    it("force PKCE S256 et demande openid email profile sans offline_access (D1)", () => {
      const query = idp.lastAuthorize();
      expect(query?.get("code_challenge_method")).toBe("S256");
      expect(query?.get("code_challenge")).toBeTruthy();
      const scopes = (query?.get("scope") ?? "").split(/[ ,]+/);
      expect(scopes).toEqual(expect.arrayContaining(["openid", "email", "profile"]));
      expect(scopes).not.toContain("offline_access");
    });
  });
});
