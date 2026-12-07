import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { signIn, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, registerTestProvider, ssoSignIn, type SsoSignInResult } from "../test-helpers/sso-flow";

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

async function countOrganizations(app: TestApp): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM organization`;
  return rows[0].n;
}

async function countSessions(app: TestApp, userId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session WHERE "userId" = ${userId}`;
  return rows[0].n;
}

async function userIdOf(app: TestApp, email: string): Promise<string | null> {
  const rows = await app.basePrisma.$queryRaw<{ id: string }[]>`SELECT id FROM "user" WHERE email = ${email}`;
  return rows[0]?.id ?? null;
}

function freshEmail(label: string): string {
  return `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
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
    let membershipsBefore: { organizationId: string; role: string }[];
    let redirectURI: string;
    let result: SsoSignInResult;

    beforeAll(async () => {
      member = await signup(app, "sso-member");
      await addSoleMember(app, owner.cookie, orgA, member.userId, "member");
      membershipsBefore = await memberRows(app, member.userId);

      // D10 : l'IdP de ce cas dit email_verified false ; la liaison n'a lieu que parce que le propriétaire fait confiance
      // à l'email du fournisseur (trustIdpEmail). Le refus sans cette confiance est prouvé dans sso-email-verified.spec.ts.
      const registered = await registerTestProvider(app, owner.cookie, {
        idp,
        providerId: PROVIDER_ID,
        organizationId: orgA,
        domains: ["nolvi.test"],
        trustIdpEmail: true,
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

    it("active l'organisation du fournisseur", async () => {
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
  describe("création à la volée (D3)", () => {
    function configureJit(jitEnabled: boolean, jitRole?: string): Promise<unknown> {
      return app.auth.api.updateSSOProvider({
        headers: new Headers({ cookie: owner.cookie }),
        body: { providerId: PROVIDER_ID, jitEnabled, ...(jitRole ? { jitRole } : {}) },
      } as never);
    }

    it("refuse un inconnu quand la création est fermée, vers /login?sso=failed, sans créer d'utilisateur", async () => {
      const email = freshEmail("jit-off");
      idp.setUser({ sub: "idp-sub-jit-off", email, name: "Inconnu", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).toContain("/login?sso=failed");
      expect(result.cookie).toBe("");
      expect(await countUsers(app, email)).toBe(0);
    });

    describe("ouverte", () => {
      let orgCountBefore: number;
      let viewerEmail: string;
      let viewerId: string;
      let viewerSession: SsoSignInResult;

      beforeAll(async () => {
        await configureJit(true);
        orgCountBefore = await countOrganizations(app);
        viewerEmail = freshEmail("jit-viewer");
        idp.setUser({ sub: "idp-sub-jit-viewer", email: viewerEmail, name: "Nouveau Viewer" });
        viewerSession = await ssoSignIn(app, { providerId: PROVIDER_ID });
        viewerId = (await userIdOf(app, viewerEmail)) ?? "";
      });

      it("crée l'utilisateur viewer de l'org du fournisseur, sans org personnelle ni rôle owner, session déjà sur cette org", async () => {
        expect(viewerSession.location).not.toContain("sso=failed");
        expect(viewerId).not.toBe("");
        expect(await memberRows(app, viewerId)).toEqual([{ organizationId: orgA, role: "viewer" }]);
        expect(await countOrganizations(app)).toBe(orgCountBefore);
        expect(await activeOrgId(app, viewerSession.cookie)).toBe(orgA);
        expect(await accountProviders(app, viewerId)).toEqual(["acme-sso"]);
      });

      it("relie le même utilisateur à la seconde connexion : ni doublon, ni second compte, une adhésion", async () => {
        const again = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(again.location).not.toContain("sso=failed");
        expect(await countUsers(app, viewerEmail)).toBe(1);
        expect(await accountProviders(app, viewerId)).toEqual(["acme-sso"]);
        expect(await memberRows(app, viewerId)).toHaveLength(1);
        expect(await activeOrgId(app, again.cookie)).toBe(orgA);
      });

      it("crée le rôle member quand le propriétaire le configure", async () => {
        await configureJit(true, "member");
        const email = freshEmail("jit-member");
        idp.setUser({ sub: "idp-sub-jit-member", email, name: "Nouveau Member" });

        const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(result.location).not.toContain("sso=failed");
        const userId = (await userIdOf(app, email)) ?? "";
        expect(await memberRows(app, userId)).toEqual([{ organizationId: orgA, role: "member" }]);
      });

      it("annule tout si l'insertion de l'adhésion échoue, puis réussit après la panne (Pitfall 7b)", async () => {
        const email = freshEmail("jit-fault");
        idp.setUser({ sub: "idp-sub-jit-fault", email, name: "Panne" });
        const orgCount = await countOrganizations(app);
        // Imite une insertion d'adhésion qui échoue : le déclencheur lève pour l'utilisateur créé avec cet email.
        await app.basePrisma.$executeRawUnsafe(`
          CREATE FUNCTION sso_login_spec_fail_member_insert() RETURNS trigger AS $$
          BEGIN
            IF EXISTS (SELECT 1 FROM "user" WHERE id = NEW."userId" AND email = '${email}') THEN
              RAISE EXCEPTION 'insertion member refusée (test)';
            END IF;
            RETURN NEW;
          END $$ LANGUAGE plpgsql`);
        await app.basePrisma.$executeRawUnsafe(
          `CREATE TRIGGER sso_login_spec_fail_member BEFORE INSERT ON member FOR EACH ROW EXECUTE FUNCTION sso_login_spec_fail_member_insert()`,
        );
        try {
          const failed = await ssoSignIn(app, { providerId: PROVIDER_ID });

          expect(failed.cookie).toBe("");
          expect(await userIdOf(app, email)).toBeNull();
          expect(await countOrganizations(app)).toBe(orgCount);
        } finally {
          await app.basePrisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS sso_login_spec_fail_member ON member`);
          await app.basePrisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS sso_login_spec_fail_member_insert()`);
        }

        const retry = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(retry.location).not.toContain("sso=failed");
        const userId = (await userIdOf(app, email)) ?? "";
        expect(userId).not.toBe("");
        expect(await memberRows(app, userId)).toEqual([{ organizationId: orgA, role: "member" }]);
        expect(await countOrganizations(app)).toBe(orgCount);
        expect(await countSessions(app, userId)).toBe(1);
      });
    });
  });
});
