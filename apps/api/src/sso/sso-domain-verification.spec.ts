import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SsoProviderDto, SsoSettingsDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { startFakeOidcIdp, type FakeOidcIdp } from "../test-helpers/fake-oidc-idp";
import { installFakeDns, type FakeDns } from "../test-helpers/fake-dns";
import { addSoleMember, markProviderDomainVerified, ssoSignIn, ssoSignInStart } from "../test-helpers/sso-flow";

// D9 (H2, cause racine de H1) : aucune connexion SSO ne démarre sur un fournisseur dont les domaines ne sont pas
// prouvés. Le propriétaire lit l'enregistrement TXT à publier, le publie (DNS remplacé par fake-dns), le fait
// vérifier, puis les membres se connectent. Postgres réel, plugin réel, fournisseur créé par l'API du propriétaire
// (POST /api/orgs/me/sso), jamais par un raccourci serveur. Aucune requête DNS réelle.

const PROVIDER_ID = "preuve";
const DOMAIN = "nolvi.test";
const RECORD_NAME = `_nolvi-sso-${PROVIDER_ID}.${DOMAIN}`;
const SSO_PATH = "/api/orgs/me/sso";
const DEV_TRUSTED_ORIGINS = "http://localhost:5173,http://localhost:5174";
const BOOT_TIMEOUT_MS = 180_000;

interface VerificationBody {
  value: string;
  records: { domain: string; name: string }[];
}

// Textes du catalogue de l'API (plan 02.2-14) : la réponse porte ceux-ci, jamais le texte du plugin.
const FAILED_FR =
  "Enregistrement TXT introuvable ou différent. Vérifiez-le dans la zone DNS de chaque domaine, puis réessayez : la propagation peut prendre quelques minutes.";
const FAILED_EN =
  "TXT record not found or different. Check it in the DNS zone of each domain, then try again: propagation can take a few minutes.";
const PLUGIN_TEXT = /Unable to verify|Try again later|DOMAIN_VERIFICATION/;
const VERIFY_LIMIT_PER_MINUTE = 10;

async function orgIdOf(app: TestApp, userId: string): Promise<string> {
  const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
    SELECT "organizationId" FROM member WHERE "userId" = ${userId} ORDER BY "createdAt" ASC LIMIT 1`;
  return rows[0].organizationId;
}

describe("e2e SSO : preuve DNS du domaine avant toute connexion (D9)", () => {
  let idp: FakeOidcIdp;
  let dns: FakeDns;
  let app: TestApp;
  let owner: SignedUp;
  let member: SignedUp;
  let orgA: string;
  let resetThrottle: () => void = () => undefined;
  // Valeur TXT qui a prouvé le premier fournisseur : elle ne doit jamais prouver un fournisseur recréé.
  let provenValue = "";

  const ownerFetch = (method: string, path: string, body?: unknown) =>
    fetch(`${app.baseUrl}${SSO_PATH}${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const readVerification = async (): Promise<VerificationBody> => {
    const res = await ownerFetch("GET", "/domain-verification");
    expect(res.status).toBe(200);
    return (await res.json()) as VerificationBody;
  };

  beforeAll(async () => {
    dns = installFakeDns();
    idp = await startFakeOidcIdp();
    app = await bootTestApp({
      env: { BETTER_AUTH_TRUSTED_ORIGINS: `${DEV_TRUSTED_ORIGINS},${idp.origin}` },
    });
    owner = await signup(app, "dv-owner");
    orgA = await orgIdOf(app, owner.userId);
    await setActive(app, owner.cookie, orgA);
    member = await signup(app, "dv-member");
    await addSoleMember(app, owner.cookie, orgA, member.userId, "member");
    const created = await ownerFetch("POST", "", {
      providerId: PROVIDER_ID,
      issuer: idp.issuer,
      clientId: idp.client.clientId,
      clientSecret: idp.client.clientSecret,
      domains: [DOMAIN],
      jitEnabled: false,
      jitRole: "viewer",
    });
    expect(created.status).toBe(201);

    // La limite de la route de vérification (10 par minute) est partagée par toute la spec : remise à zéro avant chaque
    // cas, pour que seul le cas dédié atteigne 429.
    const { getStorageToken } = await import("@nestjs/throttler");
    const nestApp = (app as unknown as { _nestApp?: { get: (token: unknown, options: object) => unknown } })._nestApp;
    const storages = (nestApp?.get(getStorageToken(), { strict: false, each: true }) ?? []) as {
      storage?: Map<string, unknown>;
      hitExpirations?: Map<string, unknown>;
    }[];
    resetThrottle = () => {
      for (const storage of storages) {
        storage.storage?.clear();
        storage.hitExpirations?.clear();
      }
    };
  }, BOOT_TIMEOUT_MS);

  beforeEach(() => resetThrottle());

  afterAll(async () => {
    dns?.restore();
    await app?.stop();
    await idp?.stop();
  });

  describe("tracer : preuve, puis connexion", () => {
    it("GET rend domainVerified faux tant que la preuve n'est pas faite", async () => {
      const res = await ownerFetch("GET", "");

      expect(res.status).toBe(200);
      expect(((await res.json()) as SsoSettingsDto).provider?.domainVerified).toBe(false);
    });

    it("refuse le départ de la connexion SSO tant que le domaine n'est pas prouvé (401, aucune session)", async () => {
      const start = await ssoSignInStart(app, { providerId: PROVIDER_ID });

      expect(start.status).toBe(401);
      expect(start.cookie).not.toMatch(/session_token/);
    });

    it("rend à l'owner l'enregistrement TXT à publier, la même valeur à chaque lecture", async () => {
      const first = await readVerification();
      const second = await readVerification();

      expect(first.value.length).toBeGreaterThan(0);
      expect(first.records).toEqual([{ domain: DOMAIN, name: RECORD_NAME }]);
      expect(second.value).toBe(first.value);
    });

    it("contrôle négatif : sans enregistrement publié, la vérification répond 400 générique et la connexion reste refusée", async () => {
      dns.clear();

      const res = await ownerFetch("POST", "/domain-verification/verify");
      const body = (await res.json()) as { message?: string };

      expect(res.status).toBe(400);
      expect(typeof body.message).toBe("string");
      expect(body.message).not.toMatch(/Unable to verify|DOMAIN_VERIFICATION/);
      expect((await ssoSignInStart(app, { providerId: PROVIDER_ID })).status).toBe(401);
    });

    it("enregistrement publié : la vérification passe (200) et le membre se connecte par SSO", async () => {
      const { value } = await readVerification();
      dns.publishTxt(RECORD_NAME, [value]);
      provenValue = value;

      const res = await ownerFetch("POST", "/domain-verification/verify");

      expect(res.status).toBe(200);
      idp.setUser({ sub: "idp-sub-dv-member", email: member.email, name: "Membre", email_verified: true });
      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
    });

    it("le faux DNS a bien reçu la requête : le plugin n'a pas interrogé le réseau", () => {
      expect(dns.queries).toContain(RECORD_NAME);
    });
  });

  describe("statut de la preuve et domaines modifiés", () => {
    const SECOND_DOMAIN = "acme.test";
    const SECOND_RECORD_NAME = `_nolvi-sso-${PROVIDER_ID}.${SECOND_DOMAIN}`;

    const readProvider = async (): Promise<SsoProviderDto> => {
      const res = await ownerFetch("GET", "");
      expect(res.status).toBe(200);
      return ((await res.json()) as SsoSettingsDto).provider as SsoProviderDto;
    };

    const memberSignsIn = async (): Promise<void> => {
      idp.setUser({ sub: "idp-sub-dv-member", email: member.email, name: "Membre", email_verified: true });
      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
    };

    it("GET rend domainVerified vrai une fois la preuve faite", async () => {
      expect((await readProvider()).domainVerified).toBe(true);
    });

    it("ajouter un domaine remet la preuve à faux : connexion refusée jusqu'à une nouvelle vérification des deux noms", async () => {
      const patched = await ownerFetch("PATCH", "", { domains: [DOMAIN, SECOND_DOMAIN] });
      expect(patched.status).toBe(200);
      expect(((await patched.json()) as SsoProviderDto).domainVerified).toBe(false);
      expect((await ssoSignInStart(app, { providerId: PROVIDER_ID })).status).toBe(401);

      const { value, records } = await readVerification();
      expect(records).toEqual([
        { domain: DOMAIN, name: RECORD_NAME },
        { domain: SECOND_DOMAIN, name: SECOND_RECORD_NAME },
      ]);
      // H2 : le premier domaine reste prouvé, le second (non contrôlé) ne répond pas : la preuve échoue en entier.
      dns.publishTxt(RECORD_NAME, [value]);
      const partial = await ownerFetch("POST", "/domain-verification/verify");
      expect(partial.status).toBe(400);
      expect((await readProvider()).domainVerified).toBe(false);
      expect((await ssoSignInStart(app, { providerId: PROVIDER_ID })).status).toBe(401);

      dns.publishTxt(SECOND_RECORD_NAME, [value]);
      const verified = await ownerFetch("POST", "/domain-verification/verify");

      expect(verified.status).toBe(200);
      expect(((await verified.json()) as SsoProviderDto).domainVerified).toBe(true);
      await memberSignsIn();
    });

    it("réordonner les mêmes domaines (ou changer la casse) garde la preuve et la connexion", async () => {
      const patched = await ownerFetch("PATCH", "", { domains: ["ACME.test", DOMAIN] });

      expect(patched.status).toBe(200);
      expect(((await patched.json()) as SsoProviderDto).domainVerified).toBe(true);
      expect((await readProvider()).domainVerified).toBe(true);
      await memberSignsIn();
    });
  });

  // Garde-fous de régression : ils tiennent dès la tâche 1 (routes natives dans SSO_DISABLED_PATHS, @OrgRoles owner).
  describe("accès : routes natives fermées, routes du propriétaire réservées à l'owner", () => {
    let viewer: SignedUp;

    beforeAll(async () => {
      await setActive(app, member.cookie, orgA);
      viewer = await signup(app, "dv-viewer");
      await addMember(app, owner.cookie, orgA, viewer.userId, "viewer");
      await setActive(app, viewer.cookie, orgA);
    });

    it.each([["/api/auth/sso/request-domain-verification"], ["/api/auth/sso/verify-domain"]])(
      "la route native %s répond 404, même avec le cookie de l'owner et un corps valide",
      async (path) => {
        const res = await fetch(`${app.baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: owner.cookie, origin: app.baseUrl },
          body: JSON.stringify({ providerId: PROVIDER_ID }),
        });

        expect(res.status).toBe(404);
      },
    );

    it.each([
      ["un membre", () => member],
      ["un lecteur", () => viewer],
    ])("%s reçoit 403 en lecture du jeton comme en vérification", async (_label, who) => {
      const read = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification`, { headers: { cookie: who().cookie } });
      const verify = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification/verify`, {
        method: "POST",
        headers: { cookie: who().cookie },
      });

      expect(read.status).toBe(403);
      expect(verify.status).toBe(403);
    });

    it("un appel anonyme reçoit 401 sur les deux routes", async () => {
      const read = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification`);
      const verify = await fetch(`${app.baseUrl}${SSO_PATH}/domain-verification/verify`, { method: "POST" });

      expect(read.status).toBe(401);
      expect(verify.status).toBe(401);
    });
  });

  describe("fournisseur supprimé puis recréé sous le même identifiant", () => {
    it("reçoit un nouveau jeton : l'ancienne valeur TXT ne le prouve pas", async () => {
      expect(provenValue).not.toBe("");
      const removed = await ownerFetch("DELETE", "");
      expect(removed.status).toBe(204);
      // IN-04 : la suppression emporte la ligne `verification` du jeton, aucun jeton mort ne reste.
      const leftovers = await app.basePrisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM "verification" WHERE "identifier" = ${`_nolvi-sso-${PROVIDER_ID}`}`;
      expect(leftovers[0].n).toBe(0);
      const created = await ownerFetch("POST", "", {
        providerId: PROVIDER_ID,
        issuer: idp.issuer,
        clientId: idp.client.clientId,
        clientSecret: idp.client.clientSecret,
        domains: [DOMAIN],
        jitEnabled: false,
        jitRole: "viewer",
      });
      expect(created.status).toBe(201);

      const { value } = await readVerification();
      expect(value).not.toBe(provenValue);
      dns.clear();
      dns.publishTxt(RECORD_NAME, [provenValue]);
      const verify = await ownerFetch("POST", "/domain-verification/verify");

      expect(verify.status).toBe(400);
      expect((await ssoSignInStart(app, { providerId: PROVIDER_ID })).status).toBe(401);
    });
  });

  describe("erreurs de vérification traduites (plan 02.2-14)", () => {
    const SECOND_DOMAIN = "acme.test";
    const SECOND_RECORD_NAME = `_nolvi-sso-${PROVIDER_ID}.${SECOND_DOMAIN}`;

    const verify = (headers: Record<string, string> = {}) =>
      fetch(`${app.baseUrl}${SSO_PATH}/domain-verification/verify`, {
        method: "POST",
        headers: { cookie: owner.cookie, ...headers },
      });

    it("TXT absent pour un domaine : 400 domain_verification_failed qui le nomme, en français puis en anglais, sans le texte du plugin", async () => {
      const patched = await ownerFetch("PATCH", "", { domains: [DOMAIN, SECOND_DOMAIN] });
      expect(patched.status).toBe(200);
      const { value } = await readVerification();
      dns.clear();
      dns.publishTxt(RECORD_NAME, [value]);

      const fr = await verify();
      const frText = await fr.text();
      const en = await verify({ "accept-language": "en" });
      const enText = await en.text();

      expect(fr.status).toBe(400);
      expect(JSON.parse(frText)).toMatchObject({ code: "domain_verification_failed", domain: SECOND_DOMAIN, message: FAILED_FR });
      expect(en.status).toBe(400);
      expect(JSON.parse(enText)).toMatchObject({ code: "domain_verification_failed", domain: SECOND_DOMAIN, message: FAILED_EN });
      expect(frText).not.toMatch(PLUGIN_TEXT);
      expect(enText).not.toMatch(PLUGIN_TEXT);
    });

    it("jeton expiré : 409 domain_verification_expired, puis la lecture suivante rend une nouvelle valeur", async () => {
      const { value: before } = await readVerification();
      await app.basePrisma.$executeRaw`
        UPDATE verification SET "expiresAt" = now() - interval '1 minute' WHERE identifier = ${`_nolvi-sso-${PROVIDER_ID}`}`;

      const res = await verify();

      expect(res.status).toBe(409);
      expect(((await res.json()) as { code?: string }).code).toBe("domain_verification_expired");
      const { value: after } = await readVerification();
      expect(after).not.toBe(before);
    });

    it("fournisseur déjà vérifié : vérifier et lire le jeton répondent 409 domain_already_verified", async () => {
      const { value } = await readVerification();
      dns.publishTxt(RECORD_NAME, [value]);
      dns.publishTxt(SECOND_RECORD_NAME, [value]);
      expect((await verify()).status).toBe(200);

      const again = await verify();
      const read = await ownerFetch("GET", "/domain-verification");

      expect(again.status).toBe(409);
      expect(((await again.json()) as { code?: string }).code).toBe("domain_already_verified");
      expect(read.status).toBe(409);
      expect(((await read.json()) as { code?: string }).code).toBe("domain_already_verified");
    });
  });

  describe("limite de la route de vérification (T-02.2-63)", () => {
    it("la 11e vérification dans la minute répond 429 : l'owner ne peut pas enchaîner les requêtes DNS", async () => {
      const statuses: number[] = [];
      for (let call = 0; call < VERIFY_LIMIT_PER_MINUTE; call += 1) {
        statuses.push((await ownerFetch("POST", "/domain-verification/verify")).status);
      }

      const over = await ownerFetch("POST", "/domain-verification/verify");

      expect(statuses).not.toContain(429);
      expect(over.status).toBe(429);
    });
  });

  describe("politique, anciennes lignes et provisionnement (plan 02.2-14)", () => {
    const setDomainVerified = (value: boolean | null) =>
      app.basePrisma.$executeRaw`UPDATE "ssoProvider" SET "domainVerified" = ${value} WHERE "providerId" = ${PROVIDER_ID}`;

    const membershipsOf = (userId: string) =>
      app.basePrisma.$queryRaw<{ organizationId: string; role: string }[]>`
        SELECT "organizationId", role FROM member WHERE "userId" = ${userId}`;

    const freshEmail = (label: string) => `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@${DOMAIN}`;

    it("ligne antérieure à D9 (domainVerified NULL) : refusée au départ, lue non prouvée, puis prouvée par l'owner", async () => {
      await setDomainVerified(null);
      const warnings = vi.spyOn(console, "warn");
      try {
        expect((await ssoSignInStart(app, { providerId: PROVIDER_ID })).status).toBe(401);
        // IN-01 : le refus du plugin laisse une raison au journal de l'API, sans email ni identifiant (D5).
        const lines = warnings.mock.calls.map((call) => call.map(String).join(" "));
        expect(lines).toContain("Nolvi : connexion SSO refusée sso_domain_unverified");
        expect(lines.join(" ")).not.toContain(PROVIDER_ID);
        expect(lines.join(" ")).not.toContain("@");
      } finally {
        warnings.mockRestore();
      }
      const read = await ownerFetch("GET", "");
      expect(((await read.json()) as SsoSettingsDto).provider?.domainVerified).toBe(false);

      const { value, records } = await readVerification();
      for (const record of records) dns.publishTxt(record.name, [value]);
      expect((await ownerFetch("POST", "/domain-verification/verify")).status).toBe(200);
      idp.setUser({ sub: "idp-sub-dv-member", email: member.email, name: "Membre", email_verified: true });
      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });
      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
    });

    // WR-01 : l'empreinte du fournisseur posée au départ contient `domainVerified` ; le plugin la compare au retour avant
    // son contrôle de preuve (401 JSON). La preuve qui tombe en cours de route finit donc en redirection vers la page de
    // connexion. Ce test fige cet ordre : une montée de version qui l'inverse le fait échouer.
    it("le retour (callback) est refusé quand la preuve tombe entre le départ et le retour : redirection générique, aucune session", async () => {
      idp.setUser({ sub: "idp-sub-dv-member", email: member.email, name: "Membre", email_verified: true });

      const result = await ssoSignIn(app, {
        providerId: PROVIDER_ID,
        beforeCallback: async () => {
          await setDomainVerified(false);
        },
      });
      await markProviderDomainVerified(app, PROVIDER_ID);

      expect(result.status).toBe(302);
      expect(result.location).toContain("sso=failed");
      expect(result.location).toContain("error_description=sso_provider_changed_during_authentication");
      expect(result.cookie).toBe("");
    });

    it("domaine prouvé, JIT actif : un compte existant hors de l'organisation n'est ni lié ni ajouté", async () => {
      expect((await ownerFetch("PATCH", "", { jitEnabled: true, jitRole: "viewer" })).status).toBe(200);
      const outsider = await signup(app, "dv-outsider");
      const before = await membershipsOf(outsider.userId);
      idp.setUser({ sub: "idp-sub-dv-outsider", email: outsider.email, name: "Extérieur", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).toContain("sso=failed");
      expect(result.cookie).toBe("");
      expect(await membershipsOf(outsider.userId)).toEqual(before);
      const linked = await app.basePrisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM account WHERE "userId" = ${outsider.userId} AND "providerId" = ${PROVIDER_ID}`;
      expect(linked).toHaveLength(0);
    });

    // Garde de régression sur organizationProvisioning.disabled : le plugin n'ajoute aucun membre par domaine prouvé.
    it("domaine prouvé, JIT actif en viewer : l'inconnu créé a une seule adhésion, celle de Nolvi", async () => {
      const email = freshEmail("dv-jit");
      idp.setUser({ sub: "idp-sub-dv-jit", email, name: "Nouveau", email_verified: true });

      const result = await ssoSignIn(app, { providerId: PROVIDER_ID });

      expect(result.location).not.toContain("sso=failed");
      expect(result.cookie).not.toBe("");
      const users = await app.basePrisma.$queryRaw<{ id: string }[]>`SELECT id FROM "user" WHERE email = ${email}`;
      expect(users).toHaveLength(1);
      expect(await membershipsOf(users[0].id)).toEqual([{ organizationId: orgA, role: "viewer" }]);
    });
  });
});
