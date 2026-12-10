import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, markProviderDomainVerified, ssoSignIn } from "../test-helpers/sso-flow";

// CR-01 (revue 02.2) : une seconde identité du fournisseur (autre `sub`, même email) ne reprend jamais un membre déjà
// lié à ce fournisseur. Cas voisin : supprimer puis recréer le fournisseur sous le même identifiant ne garde aucun
// `sub` périmé (le plugin supprime les lignes `account`) et ne verrouille personne dehors. Vrai flux, Postgres réel.

const SSO_PATH = "/api/orgs/me/sso";
const PROVIDER_ID = "liaison";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

async function boundSubs(app: TestApp, userId: string): Promise<string[]> {
  const rows = await app.basePrisma.$queryRaw<{ accountId: string }[]>`
    SELECT "accountId" FROM account WHERE "userId" = ${userId} AND "providerId" = ${PROVIDER_ID} ORDER BY "accountId"`;
  return rows.map((row) => row.accountId);
}

async function sessionCount(app: TestApp, userId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM session WHERE "userId" = ${userId}`;
  return rows[0].n;
}

describe("e2e liaison d'identité SSO : un membre, une identité par fournisseur (CR-01)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let member: SignedUp;
  let orgA: string;

  // D9 : le sujet de cette spec est la liaison, pas la preuve de domaine : le domaine est marqué prouvé après la création.
  const createProvider = async () => {
    const res = await fetch(`${app.baseUrl}${SSO_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        providerId: PROVIDER_ID,
        issuer: idp.issuer,
        clientId: idp.client.clientId,
        clientSecret: idp.client.clientSecret,
        domains: ["nolvi.test"],
        jitEnabled: false,
        jitRole: "viewer",
      }),
    });
    if (res.status === 201) await markProviderDomainVerified(app, PROVIDER_ID);
    return res;
  };
  const deleteProvider = () => fetch(`${app.baseUrl}${SSO_PATH}`, { method: "DELETE", headers: { cookie: owner.cookie } });

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "liaison-owner");
    orgA = await orgIdOf(app, owner.userId);
    await setActive(app, owner.cookie, orgA);
    member = await signup(app, "liaison-member");
    await addSoleMember(app, owner.cookie, orgA, member.userId, "member");
    expect((await createProvider()).status).toBe(201);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("refuse un second sub avec l'email d'un membre déjà lié : aucune liaison ajoutée, aucune session", async () => {
    idp.setUser({ sub: "idp-sub-a", email: member.email, name: "Membre", email_verified: true });
    const first = await ssoSignIn(app, { providerId: PROVIDER_ID });
    expect(first.location).not.toContain("sso=failed");
    expect(await boundSubs(app, member.userId)).toEqual(["idp-sub-a"]);
    const sessionsBefore = await sessionCount(app, member.userId);

    idp.setUser({ sub: "idp-sub-b", email: member.email, name: "Usurpateur", email_verified: true });
    const second = await ssoSignIn(app, { providerId: PROVIDER_ID });

    expect(second.location).toContain("/login?sso=failed");
    expect(second.cookie).toBe("");
    expect(await boundSubs(app, member.userId)).toEqual(["idp-sub-a"]);
    expect(await sessionCount(app, member.userId)).toBe(sessionsBefore);
  });

  it("le sub d'origine se reconnecte encore après la tentative refusée", async () => {
    idp.setUser({ sub: "idp-sub-a", email: member.email, name: "Membre", email_verified: true });

    const again = await ssoSignIn(app, { providerId: PROVIDER_ID });

    expect(again.location).not.toContain("sso=failed");
    expect(again.cookie).not.toBe("");
  });

  describe("fournisseur supprimé puis recréé sous le même identifiant", () => {
    it("ne garde aucune liaison périmée : le membre se lie avec sa nouvelle identité, l'ancienne est refusée ensuite", async () => {
      expect((await deleteProvider()).status).toBe(204);
      expect(await boundSubs(app, member.userId)).toEqual([]);
      expect((await createProvider()).status).toBe(201);

      idp.setUser({ sub: "idp-sub-new", email: member.email, name: "Membre", email_verified: true });
      const relinked = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(relinked.location).not.toContain("sso=failed");
      expect(relinked.cookie).not.toBe("");
      expect(await boundSubs(app, member.userId)).toEqual(["idp-sub-new"]);

      idp.setUser({ sub: "idp-sub-a", email: member.email, name: "Ancienne identité", email_verified: true });
      const stale = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(stale.location).toContain("/login?sso=failed");
      expect(stale.cookie).toBe("");
      expect(await boundSubs(app, member.userId)).toEqual(["idp-sub-new"]);
    });
  });
});
