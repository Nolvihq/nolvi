import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, markProviderDomainVerified, registerTestProvider, ssoSignIn } from "../test-helpers/sso-flow";
import { AUTH_MESSAGES } from "../../../../packages/auth/src/auth-messages.i18n";

// Isolation des organisations à la connexion SSO (plan 02.2-04, SSO-03, D2 D3) : le fournisseur d'une organisation
// ne connecte, ne lie et ne crée que des membres de cette organisation. Vrai flux de redirections contre un faux
// fournisseur d'identité, Postgres réel. Un seul bootTestApp pour la spec ; chaque cas pose sa propre configuration
// de fournisseur (domaines, création à la volée) et la remet à l'état de départ.

const PROVIDER_ID = "org-a";
const DOMAIN = "nolvi.test";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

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

async function activeOrgId(app: TestApp, cookie: string): Promise<string | null> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session: { activeOrganizationId: string | null } };
  return body.session.activeOrganizationId;
}

describe("e2e isolation des organisations à la connexion SSO", () => {
  function setActiveHttp(cookie: string, organizationId: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId }),
    });
  }

  let idp: FakeOidcIdp;
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  let orgB: string;

  // Chaque cas pose sa configuration : le fournisseur repart d'un état connu (domaine listé, création fermée).
  // D9 : changer `domain` remet la preuve à faux ; le sujet de cette spec est l'isolation, pas la preuve, donc le
  // domaine est marqué prouvé après chaque écriture.
  async function configure(config: { domain?: string; jitEnabled?: boolean; jitRole?: string }): Promise<unknown> {
    const result = await app.auth.api.updateSSOProvider({
      headers: new Headers({ cookie: ownerA.cookie }),
      body: { providerId: PROVIDER_ID, ...config },
    } as never);
    await markProviderDomainVerified(app, PROVIDER_ID);
    return result;
  }

  function resetProvider(): Promise<unknown> {
    return configure({ domain: DOMAIN, jitEnabled: false, jitRole: "viewer" });
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    ownerA = await signup(app, "iso-owner-a");
    ownerB = await signup(app, "iso-owner-b");
    orgA = await orgIdOf(app, ownerA.userId);
    orgB = await orgIdOf(app, ownerB.userId);
    await registerTestProvider(app, ownerA.cookie, {
      idp,
      providerId: PROVIDER_ID,
      organizationId: orgA,
      domains: [DOMAIN],
    });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  describe("le propriétaire de l'org B, dont l'email est dans le domaine listé par l'org A", () => {
    async function expectRefusedAndUntouched(): Promise<void> {
      const membershipsBefore = await memberRows(app, ownerB.userId);
      const providersBefore = await accountProviders(app, ownerB.userId);
      const sessionsBefore = await countSessions(app, ownerB.userId);
      idp.setUser({ sub: "idp-owner-b", email: ownerB.email, name: "Propriétaire B", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).toContain("/login?sso=failed");
      expect(result.cookie).toBe("");
      expect(await accountProviders(app, ownerB.userId)).toEqual(providersBefore);
      expect(await accountProviders(app, ownerB.userId)).not.toContain(PROVIDER_ID);
      expect(await memberRows(app, ownerB.userId)).toEqual(membershipsBefore);
      expect(await countSessions(app, ownerB.userId)).toBe(sessionsBefore);
    }

    it("est refusé par le fournisseur de l'org A, rien n'est lié ni ouvert (création fermée)", async () => {
      await resetProvider();
      await expectRefusedAndUntouched();
    });

    it("est refusé de la même façon quand la création à la volée est ouverte", async () => {
      await configure({ jitEnabled: true, jitRole: "member" });
      try {
        await expectRefusedAndUntouched();
      } finally {
        await resetProvider();
      }
    });
  });

  describe("un compte créé par inscription avec l'email d'un futur utilisateur SSO", () => {
    it("n'est pas repris : refusé même création ouverte, sans compte du fournisseur ni adhésion à l'org A", async () => {
      const victim = await signup(app, "iso-victim");
      const membershipsBefore = await memberRows(app, victim.userId);
      await configure({ jitEnabled: true });
      try {
        idp.setUser({ sub: "idp-victim", email: victim.email, name: "Victime", email_verified: true });

        const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(result.location).toContain("/login?sso=failed");
        expect(result.cookie).toBe("");
        expect(await accountProviders(app, victim.userId)).toEqual(["credential"]);
        expect(await memberRows(app, victim.userId)).toEqual(membershipsBefore);
        expect((await memberRows(app, victim.userId)).map((m) => m.organizationId)).not.toContain(orgA);
      } finally {
        await resetProvider();
      }
    });
  });

  describe("un membre de l'org A", () => {
    let member: SignedUp;

    beforeAll(async () => {
      member = await signup(app, "iso-member");
      await addSoleMember(app, ownerA.cookie, orgA, member.userId, "member");
    });

    it("dont le domaine d'email n'est pas dans la liste du fournisseur est refusé", async () => {
      await configure({ domain: "acme.test" });
      try {
        const providersBefore = await accountProviders(app, member.userId);
        idp.setUser({ sub: "idp-member-domain", email: member.email, name: "Membre", email_verified: true });

        const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(result.location).toContain("/login?sso=failed");
        expect(result.cookie).toBe("");
        expect(await accountProviders(app, member.userId)).toEqual(providersBefore);
      } finally {
        await resetProvider();
      }
    });

    it("connecté par le fournisseur de l'org A ne peut pas activer l'org B (set-active) : refus 403, jamais l'org B", async () => {
      await resetProvider();
      idp.setUser({ sub: "idp-member-active", email: member.email, name: "Membre", email_verified: true });
      const signedIn = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(signedIn.location).not.toContain("sso=failed");
      expect(await activeOrgId(app, signedIn.cookie)).toBe(orgA);

      const res = await setActiveHttp(signedIn.cookie, orgB);

      expect(res.status).toBe(403);
      // Better Auth 1.7.28 efface l'org active de la session quand l'adhésion manque (crud-org.mjs, checkMembership) :
      // la session ne passe jamais sur l'org B, elle perd seulement l'org A, que le membre peut réactiver.
      const afterRefusal = await activeOrgId(app, signedIn.cookie);
      expect(afterRefusal).not.toBe(orgB);
      expect(afterRefusal).toBeNull();
      expect((await setActiveHttp(signedIn.cookie, orgA)).status).toBe(200);
      expect(await activeOrgId(app, signedIn.cookie)).toBe(orgA);
    });
  });

  describe("création à la volée : abus", () => {
    it("ne réadmet pas un utilisateur retiré par le propriétaire, même sub et même email", async () => {
      await configure({ jitEnabled: true });
      try {
        const email = freshEmail("jit-removed");
        idp.setUser({ sub: "idp-j", email, name: "Utilisateur J" });
        const created = await ssoSignIn(app, { providerId: PROVIDER_ID });
        expect(created.location).not.toContain("sso=failed");
        const userId = (await userIdOf(app, email)) ?? "";
        expect(await memberRows(app, userId)).toEqual([{ organizationId: orgA, role: "viewer" }]);

        await app.auth.api.removeMember({
          headers: new Headers({ cookie: ownerA.cookie }),
          body: { memberIdOrEmail: email, organizationId: orgA },
        } as never);
        expect(await memberRows(app, userId)).toEqual([]);
        const sessionsBefore = await countSessions(app, userId);

        const again = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(again.location).toContain("/login?sso=failed");
        expect(again.cookie).toBe("");
        expect(await memberRows(app, userId)).toEqual([]);
        expect(await countSessions(app, userId)).toBe(sessionsBefore);
      } finally {
        await resetProvider();
      }
    });

    it("ne réadmet pas un utilisateur retiré quand le fournisseur d'identité renvoie un autre email pour le même sub (T-02.2-12)", async () => {
      await configure({ jitEnabled: true });
      try {
        const email = freshEmail("jit-changed");
        const changedEmail = freshEmail("jit-changed-new");
        idp.setUser({ sub: "idp-j-changed", email, name: "Utilisateur J2" });
        await ssoSignIn(app, { providerId: PROVIDER_ID });
        const userId = (await userIdOf(app, email)) ?? "";
        expect(userId).not.toBe("");
        await app.auth.api.removeMember({
          headers: new Headers({ cookie: ownerA.cookie }),
          body: { memberIdOrEmail: email, organizationId: orgA },
        } as never);
        const sessionsBefore = await countSessions(app, userId);

        idp.setUser({ sub: "idp-j-changed", email: changedEmail, name: "Utilisateur J2" });
        const again = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(await memberRows(app, userId)).toEqual([]);
        expect(await countSessions(app, userId)).toBe(sessionsBefore);
        // Le plugin retrouve le compte par (fournisseur, sub) : il relie la connexion à l'ancien utilisateur J, sans en
        // créer un second sous le nouvel email. Cet utilisateur n'est pas « nouveau » : aucune adhésion à la volée.
        expect(await accountProviders(app, userId)).toContain(PROVIDER_ID);
        const rebound = await userIdOf(app, changedEmail);
        expect({ location: again.location.startsWith("/login?sso=failed"), cookie: again.cookie, rebound }).toEqual({
          location: true,
          cookie: "",
          rebound: null,
        });
      } finally {
        await resetProvider();
      }
    });

    it("ne crée personne quand le rôle du fournisseur a été altéré en owner", async () => {
      await configure({ jitEnabled: true });
      await app.basePrisma.$executeRaw`UPDATE "ssoProvider" SET "jitRole" = 'owner' WHERE "providerId" = ${PROVIDER_ID}`;
      try {
        const email = freshEmail("jit-owner");
        idp.setUser({ sub: "idp-jit-owner", email, name: "Prétendu owner" });

        const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

        expect(result.location).toContain("/login?sso=failed");
        expect(result.cookie).toBe("");
        expect(await userIdOf(app, email)).toBeNull();
      } finally {
        await app.basePrisma.$executeRaw`UPDATE "ssoProvider" SET "jitRole" = 'viewer' WHERE "providerId" = ${PROVIDER_ID}`;
        await resetProvider();
      }
    });
  });

  describe("gardes HTTP : routage par domaine et SAML", () => {
    function post(path: string, body: unknown): Promise<Response> {
      return fetch(`${app.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    const refusedBodies: [string, Record<string, unknown>][] = [
      ["domain", { domain: DOMAIN, callbackURL: "/" }],
      ["email", { email: `a@${DOMAIN}`, callbackURL: "/" }],
      ["organizationSlug", { organizationSlug: "x", callbackURL: "/" }],
      ["scopes offline_access", { providerId: PROVIDER_ID, callbackURL: "/", scopes: ["offline_access"] }],
      ["requestSignUp", { providerId: PROVIDER_ID, callbackURL: "/", requestSignUp: true }],
    ];

    it.each(refusedBodies)("refuse en 400 la connexion avec %s", async (_label, body) => {
      const res = await post("/api/auth/sign-in/sso", body);

      expect(res.status).toBe(400);
    });

    it("refuse en 403 un providerType saml à la connexion", async () => {
      const res = await post("/api/auth/sign-in/sso", { providerId: PROVIDER_ID, callbackURL: "/", providerType: "saml" });

      expect(res.status).toBe(403);
    });

    it("refuse en 403 la route ACS SAML avec le message localisé, sans rien écrire", async () => {
      const accountsBefore = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM account`;
      const sessionsBefore = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session`;

      const res = await post(`/api/auth/sso/saml2/sp/acs/${PROVIDER_ID}`, { SAMLResponse: "x", RelayState: "y" });

      expect(res.status).toBe(403);
      expect([AUTH_MESSAGES.fr.SAML_UNAVAILABLE, AUTH_MESSAGES.en.SAML_UNAVAILABLE]).toContain(
        ((await res.json()) as { message: string }).message,
      );
      expect(await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM account`).toEqual(accountsBefore);
      expect(await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session`).toEqual(sessionsBefore);
    });

    it("refuse en 403 la route SLO SAML avec le message localisé", async () => {
      const res = await fetch(`${app.baseUrl}/api/auth/sso/saml2/sp/slo/${PROVIDER_ID}`);

      expect(res.status).toBe(403);
      expect([AUTH_MESSAGES.fr.SAML_UNAVAILABLE, AUTH_MESSAGES.en.SAML_UNAVAILABLE]).toContain(
        ((await res.json()) as { message: string }).message,
      );
    });
  });
});
