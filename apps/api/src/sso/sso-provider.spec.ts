import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SsoProviderDto, SsoSettingsDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signIn, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { installFakeDns, type FakeDns } from "../test-helpers/fake-dns";
import { addSoleMember, markProviderDomainVerified, ssoSignIn } from "../test-helpers/sso-flow";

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
  issuer: string;
  oidcConfig: string;
}

async function providerRow(app: TestApp, providerId: string): Promise<ProviderRow | null> {
  const rows = await app.basePrisma.$queryRaw<ProviderRow[]>`
    SELECT "organizationId", issuer, "oidcConfig" FROM "ssoProvider" WHERE "providerId" = ${providerId}`;
  return rows[0] ?? null;
}

async function roleInOrg(app: TestApp, orgId: string, email: string): Promise<string | null> {
  const rows = await app.basePrisma.$queryRaw<{ role: string }[]>`
    SELECT m.role FROM member m JOIN "user" u ON u.id = m."userId"
    WHERE m."organizationId" = ${orgId} AND u.email = ${email}`;
  return rows[0]?.role ?? null;
}

// Le filtre global rend la clé api.sso.not_found en texte traduit : jamais la clé brute.
function expectNotFoundMessage(body: { message?: string }): void {
  expect(typeof body.message).toBe("string");
  expect(body.message).not.toBe("");
  expect(body.message).not.toContain("api.sso");
}

async function hasSession(app: TestApp, cookie: string): Promise<boolean> {
  const res = await fetch(`${app.baseUrl}/api/auth/get-session`, { headers: { cookie } });
  const body = (await res.json()) as { session?: unknown } | null;
  return body !== null && body.session !== undefined && body.session !== null;
}

async function accountCount(app: TestApp, providerId: string): Promise<number> {
  const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM account WHERE "providerId" = ${providerId}`;
  return rows[0].n;
}

function freshEmail(label: string): string {
  return `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`;
}

describe("e2e /api/orgs/me/sso : création et lecture du fournisseur par l'owner", () => {
  let idp: FakeOidcIdp;
  let idpNoJwks: FakeOidcIdp;
  let dns: FakeDns;
  let app: TestApp;
  let owner: SignedUp;
  let orgA: string;
  let member: SignedUp;
  let viewer: SignedUp;
  let ownerB: SignedUp;

  const get = (cookie: string) => fetch(`${app.baseUrl}${SSO_PATH}`, { headers: { cookie } });
  const post = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  const del = (cookie: string) => fetch(`${app.baseUrl}${SSO_PATH}`, { method: "DELETE", headers: { cookie } });
  const patch = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}`, {
      method: "PATCH",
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

  // D9 : preuve du domaine par le vrai chemin de l'owner (jeton lu, TXT publié sur le faux DNS, vérification).
  async function proveDomainThroughDns(domain: string): Promise<void> {
    const read = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification`, { headers: { cookie: owner.cookie } });
    expect(read.status).toBe(200);
    const { value } = (await read.json()) as { value: string };
    dns.publishTxt(`_nolvi-sso-acme.${domain}`, [value]);
    const verified = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification/verify`, {
      method: "POST",
      headers: { cookie: owner.cookie },
    });
    expect(verified.status).toBe(200);
  }

  beforeAll(async () => {
    dns = installFakeDns();
    idp = await startFakeOidcIdp();
    idpNoJwks = await startFakeOidcIdp({ omitJwksUri: true });
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin},${idpNoJwks.origin}` },
    });
    owner = await signup(app, "sso-prov-owner");
    orgA = await orgIdOf(app, owner.userId);
    await setActive(app, owner.cookie, orgA);
    member = await signup(app, "sso-prov-member");
    await addSoleMember(app, owner.cookie, orgA, member.userId, "member");
    await setActive(app, member.cookie, orgA);
    viewer = await signup(app, "sso-prov-viewer");
    await addMember(app, owner.cookie, orgA, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgA);
    ownerB = await signup(app, "sso-prov-owner-b");
    await setActive(app, ownerB.cookie, await orgIdOf(app, ownerB.userId));
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    dns?.restore();
    await app?.stop();
    await idp?.stop();
    await idpNoJwks?.stop();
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
    // D9 : le sujet de cette spec est la configuration ; le domaine est marqué prouvé, sauf dans le cas « domains »
    // qui parcourt la preuve DNS de l'owner.
    await markProviderDomainVerified(app, "acme");
    const dto = JSON.parse(createdText) as SsoProviderDto;
    expect(dto).toEqual({
      providerId: "acme",
      issuer: idp.issuer,
      domains: ["nolvi.test"],
      clientIdLastFour: idp.client.clientId.slice(-4),
      jitEnabled: false,
      jitRole: "viewer",
      trustIdpEmail: false,
      domainVerified: false,
      redirectURI: ssoRedirectUri("acme"),
    });

    const read = await get(owner.cookie);
    const readText = await read.text();
    expect(read.status).toBe(200);
    // La création rend l'état du plugin (non prouvé) ; la lecture suit la fixture qui a marqué le domaine prouvé.
    expect(JSON.parse(readText) as SsoSettingsDto).toEqual({ provider: { ...dto, domainVerified: true } });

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

  describe("accès réservé à l'owner (T-02.2-22)", () => {
    it.each([
      ["un membre", () => member],
      ["un lecteur", () => viewer],
    ])("%s reçoit 403 en lecture comme en création", async (_label, who) => {
      const read = await get(who().cookie);
      const create = await post(who().cookie, validBody({ providerId: "intrus" }));

      expect(read.status).toBe(403);
      expect(create.status).toBe(403);
      expect(await providerRow(app, "intrus")).toBeNull();
    });
  });

  describe("un fournisseur par org (D8) et identifiant d'instance (D5)", () => {
    it("un second POST de l'org A répond 409 provider_exists", async () => {
      const res = await post(owner.cookie, validBody({ providerId: "acme-bis" }));

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("provider_exists");
      expect(await providerRow(app, "acme-bis")).toBeNull();
    });

    it("l'owner de l'org B ne peut pas reprendre l'identifiant de l'org A : 409 provider_id_taken", async () => {
      const res = await post(ownerB.cookie, validBody({ providerId: "acme" }));

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("provider_id_taken");
    });

    it("un identifiant réservé répond 409 provider_id_reserved", async () => {
      const res = await post(ownerB.cookie, validBody({ providerId: "credential" }));

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("provider_id_reserved");
    });
  });

  describe("validation de l'entrée (400)", () => {
    it.each([
      ["identifiant trop court", { providerId: "ab" }],
      ["identifiant trop long", { providerId: "a".repeat(33) }],
      ["aucun domaine", { domains: [] }],
      ["domaine avec joker", { domains: ["*.nolvi.test"] }],
      ["rôle owner", { jitRole: "owner" }],
      ["trustIdpEmail non booléen", { trustIdpEmail: "yes" }],
      ["émetteur http public", { issuer: "http://auth.example.com" }],
      ["secret absent", { clientSecret: undefined }],
    ])("refuse : %s", async (_label, overrides) => {
      const res = await post(ownerB.cookie, validBody(overrides));

      expect(res.status).toBe(400);
      expect(await providerRow(app, "acme-b")).toBeNull();
    });
  });

  describe("erreurs du fournisseur d'identité : un code stable, jamais le message du plugin", () => {
    async function expectCode(overrides: Record<string, unknown>, code: string): Promise<void> {
      const res = await post(ownerB.cookie, validBody({ providerId: "acme-b", ...overrides }));
      const body = (await res.json()) as { code?: string; message?: string };

      expect(res.status).toBe(400);
      expect(body.code).toBe(code);
      expect(typeof body.message).toBe("string");
      expect(body.message).not.toMatch(/OIDC|[Dd]iscovery|jwks_uri|Untrusted/);
      expect(await providerRow(app, "acme-b")).toBeNull();
    }

    it("un émetteur hors des origines de confiance donne origin_not_allowed", async () => {
      await expectCode({ issuer: "https://idp.example.invalid" }, "origin_not_allowed");
    });

    it("un fournisseur sans jwks_uri donne no_signing_keys", async () => {
      await expectCode({ issuer: idpNoJwks.issuer }, "no_signing_keys");
    });

    it("un émetteur différent de celui du document de découverte donne discovery_failed", async () => {
      await expectCode({ issuer: `${idp.issuer}/` }, "discovery_failed");
    });
  });

  describe("isolation entre orgs (IDOR)", () => {
    it("l'owner de l'org B lit { provider: null } alors que l'org A a un fournisseur", async () => {
      const res = await get(ownerB.cookie);

      expect(res.status).toBe(200);
      expect((await res.json()) as SsoSettingsDto).toEqual({ provider: null });
    });
  });

  describe("modification par l'owner (PATCH, SSO-01)", () => {
    it("jitEnabled et jitRole : le prochain retour SSO d'un inconnu crée un membre de rôle member", async () => {
      const res = await patch(owner.cookie, { jitEnabled: true, jitRole: "member" });
      const dto = (await res.json()) as SsoProviderDto;

      expect(res.status).toBe(200);
      expect(dto.jitEnabled).toBe(true);
      expect(dto.jitRole).toBe("member");
      expect(dto.domains).toEqual(["nolvi.test"]);

      const email = freshEmail("patch-jit");
      idp.setUser({ sub: "idp-sub-patch-jit", email, name: "Nouvelle recrue" });
      const result = await ssoSignIn(app, { providerId: "acme" });

      expect(result.location).not.toContain("sso=failed");
      expect(await roleInOrg(app, orgA, email)).toBe("member");
    });

    it("domains : un membre hors des domaines est refusé au retour SSO, le rétablissement le réadmet", async () => {
      idp.setUser({ sub: "idp-sub-patch-member", email: member.email, name: "Membre" });

      const narrowed = await patch(owner.cookie, { domains: ["acme.test"] });
      expect(narrowed.status).toBe(200);
      expect(((await narrowed.json()) as SsoProviderDto).domains).toEqual(["acme.test"]);
      // Ce cas porte sur le parcours de l'owner : la preuve repasse par le DNS simulé, pas par la fixture.
      await proveDomainThroughDns("acme.test");
      const refused = await ssoSignIn(app, { providerId: "acme" });
      expect(refused.location).toContain("sso=failed");
      expect(refused.cookie).toBe("");

      const restored = await patch(owner.cookie, { domains: ["nolvi.test"] });
      expect(restored.status).toBe(200);
      await proveDomainThroughDns("nolvi.test");
      const admitted = await ssoSignIn(app, { providerId: "acme" });
      expect(admitted.location).not.toContain("sso=failed");
      expect(admitted.cookie).not.toBe("");
    });

    it("clientSecret : le nouveau secret sert au retour suivant, clientId et PKCE restent, le secret n'est pas renvoyé (D1 D6)", async () => {
      const rotated = "fake-client-secret-rotated";
      idp.rotateSecret(rotated);
      idp.setUser({ sub: "idp-sub-patch-member", email: member.email, name: "Membre" });
      const before = await ssoSignIn(app, { providerId: "acme" });
      expect(before.cookie).toBe("");

      const res = await patch(owner.cookie, { clientSecret: rotated });
      const text = await res.text();

      expect(res.status).toBe(200);
      expect(text).not.toContain(rotated);
      expect(text).not.toContain("clientSecret");
      const config = JSON.parse((await providerRow(app, "acme"))?.oidcConfig ?? "{}") as {
        clientId?: string;
        pkce?: boolean;
        scopes?: string[];
      };
      expect(config.clientId).toBe(idp.client.clientId);
      expect(config.pkce).toBe(true);
      expect(config.scopes).toEqual(["openid", "email", "profile"]);
      const after = await ssoSignIn(app, { providerId: "acme" });
      expect(after.location).not.toContain("sso=failed");
      expect(after.cookie).not.toBe("");
    });

    it("un émetteur et un providerId dans le corps sont ignorés (D5)", async () => {
      const res = await patch(owner.cookie, { issuer: "https://other.example.com", providerId: "autre" });
      const dto = (await res.json()) as SsoProviderDto;

      expect(res.status).toBe(200);
      expect(dto.issuer).toBe(idp.issuer);
      expect(dto.providerId).toBe("acme");
      expect((await providerRow(app, "acme"))?.issuer).toBe(idp.issuer);
      expect(await providerRow(app, "autre")).toBeNull();
    });

    it("trustIdpEmail : le propriétaire le coche puis le décoche, GET le relit (D10)", async () => {
      const checked = await patch(owner.cookie, { trustIdpEmail: true });

      expect(checked.status).toBe(200);
      expect(((await checked.json()) as SsoProviderDto).trustIdpEmail).toBe(true);
      expect(((await (await get(owner.cookie)).json()) as SsoSettingsDto).provider?.trustIdpEmail).toBe(true);

      const unchecked = await patch(owner.cookie, { trustIdpEmail: false });

      expect(unchecked.status).toBe(200);
      expect(((await (await get(owner.cookie)).json()) as SsoSettingsDto).provider?.trustIdpEmail).toBe(false);
    });

    it("un corps vide répond 200 avec le fournisseur courant", async () => {
      const current = (await (await get(owner.cookie)).json()) as SsoSettingsDto;
      const res = await patch(owner.cookie, {});

      expect(res.status).toBe(200);
      expect((await res.json()) as SsoProviderDto).toEqual(current.provider);
    });
  });

  describe("garde-fous du PATCH et du DELETE (T-02.2-30, T-02.2-33)", () => {
    it.each([
      ["un membre", () => member],
      ["un lecteur", () => viewer],
    ])("%s reçoit 403 au PATCH comme au DELETE, rien ne change", async (_label, who) => {
      const before = await providerRow(app, "acme");

      const patched = await patch(who().cookie, { jitRole: "viewer" });
      const deleted = await del(who().cookie);

      expect(patched.status).toBe(403);
      expect(deleted.status).toBe(403);
      expect(await providerRow(app, "acme")).toEqual(before);
    });

    it("l'owner de l'org B reçoit 404 au PATCH et au DELETE, le fournisseur de l'org A est intact (IDOR)", async () => {
      const before = await providerRow(app, "acme");

      const patched = await patch(ownerB.cookie, { jitRole: "viewer", domains: ["pirate.test"] });
      const deleted = await del(ownerB.cookie);

      expect(patched.status).toBe(404);
      expectNotFoundMessage((await patched.json()) as { message?: string });
      expect(deleted.status).toBe(404);
      expect(await providerRow(app, "acme")).toEqual(before);
    });

    it("changer le clientId alors que des membres sont liés répond 409 identity_locked, sans rien modifier", async () => {
      const before = await providerRow(app, "acme");
      expect(await accountCount(app, "acme")).toBeGreaterThan(0);

      const res = await patch(owner.cookie, { clientId: "un-autre-client" });

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("identity_locked");
      expect(await providerRow(app, "acme")).toEqual(before);
    });
  });

  describe("suppression du fournisseur par l'owner (SSO-03, UI-SPEC A11)", () => {
    let memberSso: string;
    let memberPwd: string;
    let ownerSso: string;
    let ownerPwd: string;

    beforeAll(async () => {
      idp.setUser({ sub: "idp-sub-patch-member", email: member.email, name: "Membre" });
      memberSso = (await ssoSignIn(app, { providerId: "acme" })).cookie;
      memberPwd = await signIn(app, member.email, member.password);
      idp.setUser({ sub: "idp-sub-del-owner", email: owner.email, name: "Owner" });
      ownerSso = (await ssoSignIn(app, { providerId: "acme" })).cookie;
      ownerPwd = await signIn(app, owner.email, owner.password);
    });

    it("répond 204, ferme les sessions SSO et mot de passe du membre lié, garde celles de l'owner", async () => {
      expect(memberSso).not.toBe("");
      expect(ownerSso).not.toBe("");
      expect(await hasSession(app, memberSso)).toBe(true);
      expect(await hasSession(app, memberPwd)).toBe(true);

      const res = await del(ownerPwd);

      expect(res.status).toBe(204);
      expect(await hasSession(app, memberSso)).toBe(false);
      expect(await hasSession(app, memberPwd)).toBe(false);
      expect(await hasSession(app, ownerPwd)).toBe(true);
      expect(await hasSession(app, ownerSso)).toBe(true);
    });

    it("retire le fournisseur et ses comptes liés, GET répond { provider: null }", async () => {
      expect(await providerRow(app, "acme")).toBeNull();
      expect(await accountCount(app, "acme")).toBe(0);
      expect((await (await get(owner.cookie)).json()) as SsoSettingsDto).toEqual({ provider: null });
    });

    it("le membre garde sa place dans l'org et se reconnecte par mot de passe", async () => {
      expect(await roleInOrg(app, orgA, member.email)).toBe("member");

      const cookie = await signIn(app, member.email, member.password);

      expect(await hasSession(app, cookie)).toBe(true);
    });

    it("un second DELETE répond 404 (fournisseur introuvable), comme un PATCH", async () => {
      const second = await del(ownerPwd);
      const patched = await patch(ownerPwd, { jitRole: "viewer" });

      expect(second.status).toBe(404);
      expectNotFoundMessage((await second.json()) as { message?: string });
      expect(patched.status).toBe(404);
    });
  });
});
