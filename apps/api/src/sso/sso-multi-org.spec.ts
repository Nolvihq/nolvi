import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { registerTestProvider, ssoSignIn } from "../test-helpers/sso-flow";

// H1 (revue de sécurité 02.2), défense en profondeur : aujourd'hui chaque compte appartient à une seule organisation
// (invitations fermées, création d'organisation fermée, aucun ajout de membre en HTTP). La liaison SSO refuse en plus
// tout utilisateur membre d'une autre organisation que celle du fournisseur : le jour où l'une de ces portes s'ouvre,
// le propriétaire d'une org ne peut pas prendre le compte d'un membre d'une autre. Les trois routes fermées sont la
// condition préalable de cette hypothèse : une spec les garde.

const PROVIDER_ID = "multi-org";
const DOMAIN = "nolvi.test";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

async function membershipOrgs(app: TestApp, userId: string): Promise<string[]> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "organizationId"`;
  return rows.map((row) => row.organizationId);
}

async function count(app: TestApp, table: "organization" | "invitation" | "member"): Promise<number> {
  const rows = await app.basePrisma.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${table}"`);
  return rows[0].n;
}

describe("e2e SSO : membre de plusieurs organisations (H1)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let ownerA: SignedUp;
  let orgA: string;

  function post(path: string, cookie: string, body: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    // allowOrgCreateRoute: false retire la route de harnais : organization/create est celle de la production (fermée, D-10).
    app = await bootTestApp({
      allowOrgCreateRoute: false,
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    ownerA = await signup(app, "multi-owner-a");
    orgA = await orgIdOf(app, ownerA.userId);
    await registerTestProvider(app, ownerA.cookie, { idp, providerId: PROVIDER_ID, organizationId: orgA, domains: [DOMAIN] });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("refuse un utilisateur membre de l'org A et d'une org B, même quand A liste son domaine : aucune session, aucune liaison", async () => {
    const victim = await signup(app, "multi-victim");
    const orgB = await orgIdOf(app, victim.userId);
    await addMember(app, ownerA.cookie, orgA, victim.userId, "member");
    expect(await membershipOrgs(app, victim.userId)).toEqual([orgA, orgB].sort());
    const sessionsBefore = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session WHERE "userId" = ${victim.userId}`;
    idp.setUser({ sub: "idp-multi-victim", email: victim.email, name: "Victime", email_verified: true });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    expect(result.location).toContain("/login?sso=failed");
    expect(result.cookie).toBe("");
    const accounts = await app.basePrisma.$queryRaw<{ providerId: string }[]>`SELECT "providerId" FROM account WHERE "userId" = ${victim.userId}`;
    expect(accounts.map((a) => a.providerId)).toEqual(["credential"]);
    const sessionsAfter = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session WHERE "userId" = ${victim.userId}`;
    expect(sessionsAfter).toEqual(sessionsBefore);
  });

  it("garde un membre de la seule org A (contrôle) : la liaison réussit", async () => {
    const sole = await signup(app, "multi-sole");
    await addMember(app, ownerA.cookie, orgA, sole.userId, "member");
    await app.basePrisma.$executeRaw`DELETE FROM member WHERE "userId" = ${sole.userId} AND "organizationId" <> ${orgA}`;
    expect(await membershipOrgs(app, sole.userId)).toEqual([orgA]);
    idp.setUser({ sub: "idp-multi-sole", email: sole.email, name: "Seul", email_verified: true });

    const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

    expect(result.location).not.toContain("sso=failed");
    expect(result.cookie).not.toBe("");
  });

  describe("condition préalable : aucune 2e adhésion ne se crée en HTTP", () => {
    it("invite-member répond 403 et ne crée aucune invitation", async () => {
      const before = await count(app, "invitation");

      const res = await post("/api/auth/organization/invite-member", ownerA.cookie, {
        email: "invite@nolvi.test",
        role: "member",
        organizationId: orgA,
      });

      expect(res.status).toBe(403);
      expect(await count(app, "invitation")).toBe(before);
    });

    it("accept-invitation répond 403 et n'ajoute aucune adhésion", async () => {
      const guest = await signup(app, "multi-guest");
      const invitationId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      await app.basePrisma.$executeRaw`INSERT INTO invitation (id, "organizationId", email, role, status, "expiresAt", "inviterId")
        VALUES (${invitationId}, ${orgA}, ${guest.email}, 'member', 'pending', now() + interval '1 day', ${ownerA.userId})`;
      const before = await membershipOrgs(app, guest.userId);

      const res = await post("/api/auth/organization/accept-invitation", guest.cookie, { invitationId });

      expect(res.status).toBe(403);
      expect(await membershipOrgs(app, guest.userId)).toEqual(before);
    });

    it("create répond 403 et ne crée aucune organisation ni adhésion", async () => {
      const orgsBefore = await count(app, "organization");
      const membersBefore = await count(app, "member");

      const res = await post("/api/auth/organization/create", ownerA.cookie, { name: "Pirate", slug: `pirate-${Date.now()}` });

      expect(res.status).toBe(403);
      expect(await count(app, "organization")).toBe(orgsBefore);
      expect(await count(app, "member")).toBe(membersBefore);
    });

    it("add-member n'existe pas en HTTP : refusé, aucune adhésion ajoutée", async () => {
      const target = await signup(app, "multi-target");
      const before = await membershipOrgs(app, target.userId);

      const res = await post("/api/auth/organization/add-member", ownerA.cookie, {
        userId: target.userId,
        organizationId: orgA,
        role: "member",
      });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await membershipOrgs(app, target.userId)).toEqual(before);
    });
  });
});
