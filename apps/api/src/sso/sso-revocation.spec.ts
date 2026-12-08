import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { addSoleMember, markProviderDomainVerified, ssoSignIn } from "../test-helpers/sso-flow";

// M3 (revue de sécurité 02.2) : la révocation à la suppression du fournisseur ne laisse pas de fenêtre. Les
// utilisateurs liés sont relevés d'abord, le fournisseur est supprimé, puis leurs sessions sont fermées : une connexion
// SSO qui aboutit entre le relevé et la suppression est fermée aussi. La connexion est déclenchée pendant l'appel du
// plugin (remplacé par un enrobage), à l'endroit exact de la fenêtre.

const SSO_PATH = "/api/orgs/me/sso";
const PROVIDER_ID = "revocation";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

async function hasSession(app: TestApp, cookie: string): Promise<boolean> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session?: unknown } | null;
  return body !== null && body.session !== undefined && body.session !== null;
}

describe("e2e révocation à la suppression du fournisseur SSO : sans fenêtre (M3)", () => {
  let idp: FakeOidcIdp;
  let app: TestApp;
  let owner: SignedUp;
  let member: SignedUp;

  const send = (method: string, body?: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method,
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "revocation-owner");
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM member WHERE "userId" = ${owner.userId} LIMIT 1`;
    const orgId = rows[0].organizationId;
    await setActive(app, owner.cookie, orgId);
    member = await signup(app, "revocation-member");
    await addSoleMember(app, owner.cookie, orgId, member.userId, "member");
    const created = await send("POST", {
      providerId: PROVIDER_ID,
      issuer: idp.issuer,
      clientId: idp.client.clientId,
      clientSecret: idp.client.clientSecret,
      domains: ["nolvi.test"],
      jitEnabled: false,
      jitRole: "viewer",
    });
    expect(created.status).toBe(201);
    // D9 : le sujet de cette spec est la révocation, pas la preuve de domaine.
    await markProviderDomainVerified(app, PROVIDER_ID);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.stop();
    await idp?.stop();
  });

  it("ferme aussi la session ouverte par une connexion qui aboutit pendant la suppression", async () => {
    idp.setUser({ sub: "idp-sub-revocation", email: member.email, name: "Membre", email_verified: true });
    const before = await ssoSignIn(app, { providerId: PROVIDER_ID });
    expect(await hasSession(app, before.cookie)).toBe(true);

    let racing = "";
    const deleteProvider = app.auth.api.deleteSSOProvider.bind(app.auth.api);
    const spy = vi.spyOn(app.auth.api, "deleteSSOProvider").mockImplementation(async (...args) => {
      racing = (await ssoSignIn(app, { providerId: PROVIDER_ID })).cookie;
      return deleteProvider(...args);
    });
    let res: Response;
    try {
      res = await send("DELETE");
    } finally {
      spy.mockRestore();
    }

    expect(res.status).toBe(204);
    expect(racing).not.toBe("");
    expect(await hasSession(app, racing)).toBe(false);
    expect(await hasSession(app, before.cookie)).toBe(false);
    expect(await hasSession(app, owner.cookie)).toBe(true);
  });
});
