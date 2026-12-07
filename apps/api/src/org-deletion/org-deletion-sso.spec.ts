import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { signIn, signUpVerified, TEST_PASSWORD, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, registerTestProvider, ssoSignIn } from "../test-helpers/sso-flow";
import { downloadFreshExport, NO_ROWS, orgIdOf, orgNameOf, postDeletion, rowCounts } from "./deletion-fixtures";

// e2e suppression d'une org qui a un fournisseur SSO (plan 02.2-06, SSO-03) : Postgres réel, plugin réel, faux
// fournisseur d'identité lancé AVANT le boot (son origine est de confiance). `smtp: true` impose son propre fichier :
// les options d'auth sont figées à l'import.

const BOOT_TIMEOUT_MS = 180_000;
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const DELETED_PROVIDER = "org-del";
const KEPT_PROVIDER = "org-keep";

async function ssoRowCount(app: TestApp, providerId: string, orgId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "ssoProvider" WHERE "providerId" = ${providerId} OR "organizationId" = ${orgId}`;
  return rows[0].n;
}

async function accountCount(app: TestApp, providerId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM "account" WHERE "providerId" = ${providerId}`;
  return rows[0].n;
}

describe("e2e suppression d'organisation avec un fournisseur SSO (SSO-03 — real PG)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;

  const confirmed = async (orgId: string) => ({
    password: TEST_PASSWORD,
    orgName: await orgNameOf(app, orgId),
    keepInvoices: true,
  });

  // Owner vérifié avec son export téléchargé (preuve exigée par la suppression), un membre lié par SSO au fournisseur.
  async function orgWithLinkedMember(
    label: string,
    providerId: string,
  ): Promise<{ owner: SignedUp; orgId: string; member: SignedUp }> {
    const owner = await signUpVerified(app, `${label}-owner`);
    const orgId = await orgIdOf(app, owner.userId);
    await downloadFreshExport(app, owner.cookie);
    await vi.waitFor(() => {
      expect(app.fakeMailer.sent.some((mail) => mail.to === owner.email && mail.meta.kind === "org-export-ready")).toBe(true);
    });
    const member = await signUpVerified(app, `${label}-member`);
    await addSoleMember(app, owner.cookie, orgId, member.userId, "member");
    await registerTestProvider(app, owner.cookie, { idp, providerId, organizationId: orgId, domains: ["nolvi.test"] });
    idp.setUser({ sub: `idp-sub-${providerId}`, email: member.email, name: "Membre SSO" });
    const result = await ssoSignIn(app, { providerId });
    expect(result.location).not.toContain("sso=failed");
    expect(await accountCount(app, providerId)).toBe(1);
    return { owner, orgId, member };
  }

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      smtp: true,
      disableThrottle: true,
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
    await idp?.stop();
  });

  it("retire le fournisseur et ses comptes liés, le compte de l'owner, et laisse le membre se connecter par mot de passe", async () => {
    const { owner, orgId, member } = await orgWithLinkedMember("del-sso", DELETED_PROVIDER);
    expect(await ssoRowCount(app, DELETED_PROVIDER, orgId)).toBe(1);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await ssoRowCount(app, DELETED_PROVIDER, orgId)).toBe(0);
    expect(await accountCount(app, DELETED_PROVIDER)).toBe(0);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
    const memberRows = await rowCounts(app, orgId, member.userId);
    expect(memberRows.user).toBe(1);
    expect(memberRows.member).toBe(0);
    expect((await signIn(app, member.email, member.password)).length).toBeGreaterThan(0);
  });

  it("ne touche ni le fournisseur ni les comptes liés d'une autre org", async () => {
    const kept = await orgWithLinkedMember("keep-sso", KEPT_PROVIDER);
    const deleted = await orgWithLinkedMember("del-other", "org-del-other");

    const res = await postDeletion(app, deleted.owner.cookie, await confirmed(deleted.orgId));

    expect(res.status).toBe(204);
    expect(await ssoRowCount(app, "org-del-other", deleted.orgId)).toBe(0);
    expect(await ssoRowCount(app, KEPT_PROVIDER, kept.orgId)).toBe(1);
    expect(await accountCount(app, KEPT_PROVIDER)).toBe(1);
  });

  it("une org sans fournisseur se supprime comme avant", async () => {
    const owner = await signUpVerified(app, "del-nosso");
    const orgId = await orgIdOf(app, owner.userId);
    await downloadFreshExport(app, owner.cookie);

    const res = await postDeletion(app, owner.cookie, await confirmed(orgId));

    expect(res.status).toBe(204);
    expect(await rowCounts(app, orgId, owner.userId)).toEqual(NO_ROWS);
  });
});
