import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// RED — e2e PATCH /api/orgs/me/settings (TVA-01, TVA-05, I18N-01).
// L'endpoint N'EXISTE PAS encore (Wave 1, Plan 02) → ces tests DOIVENT échouer (404/405 attendu).
// Le helper bootTestApp + Testcontainers Postgres réel est réutilisé (pattern proposals.spec.ts).
//
// Prouve :
//  - owner PATCH vatRegime/vatNumber/country/defaultLocale → 200 et persiste (relecture org)
//  - vatNumber invalide → 400 (message localisé via nestjs-i18n — Plan 02 branche le pipe)
//  - member non-owner → 403 (RBAC @OrgRoles(["owner"]) — T-7-01 STRIDE Elevation of Privilege)
//
// Cap --maxWorkers=3 + purge Docker après suite (MEMORY.md).

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

async function signup(baseUrl: string, label: string): Promise<{ cookie: string; userId: string }> {
  const res = await fetch(`${baseUrl}${SIGNUP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      acceptTerms: true,
      email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
      password: "Sup3r-Secret-Pw!",
      name: label,
    }),
  });
  expect([200, 201]).toContain(res.status);
  const cookie = cookieFrom(res);
  const body = (await res.json()) as { user: { id: string } };
  return { cookie, userId: body.user.id };
}

describe("e2e /api/orgs/me/settings (TVA-01/05 : PATCH vatRegime, vatNumber invalide, RBAC member — real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let memberCookie: string;
  let orgId: string;

  beforeAll(async () => {
    app = await bootTestApp();

    // Créer l'owner + l'org
    ownerCookie = (await signup(app.baseUrl, "settings-owner")).cookie;
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        name: "SettingsOrg",
        slug: `settings-org-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(createRes.status);
    const org = (await createRes.json()) as { id: string };
    orgId = org.id;
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ organizationId: orgId }),
    });

    // Member NON-owner réel de la même org : signup + addMember(role:"member") + active org.
    const member = await signup(app.baseUrl, "settings-member");
    memberCookie = member.cookie;
    await app.auth.api.addMember({
      body: { userId: member.userId, organizationId: orgId, role: "member" },
      headers: new Headers({ cookie: ownerCookie }),
    });
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ organizationId: orgId }),
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("owner PATCH /api/orgs/me/settings { vatRegime, vatNumber, country, defaultLocale } → 200 et persiste", async () => {
    // Act — RED : route inexistante → 404 attendu
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        vatRegime: "FRANCHISE",
        vatNumber: "FR12345678901",
        country: "FR",
        defaultLocale: "en",
      }),
    });
    // GREEN attendu : 200
    expect(res.status).toBe(200);

    // Vérifier la persistance via relecture
    const getRes = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "GET",
      headers: { cookie: ownerCookie },
    });
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as {
      vatRegime: string;
      vatNumber: string;
      country: string;
      defaultLocale: string;
    };
    expect(body.vatRegime).toBe("FRANCHISE");
    expect(body.vatNumber).toBe("FR12345678901");
    expect(body.country).toBe("FR");
    expect(body.defaultLocale).toBe("en");
  });

  it("owner PATCH avec vatNumber invalide ('XX000') → 400 (validation jsvat-next)", async () => {
    // Act — RED : route inexistante OU validateur absent
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({
        vatNumber: "XX000",
      }),
    });
    // GREEN attendu : 400
    expect(res.status).toBe(400);
  });

  it("member non-owner PATCH /api/orgs/me/settings → 403 (RBAC @OrgRoles owner-only)", async () => {
    // Act — RED : route inexistante → 404 ; GREEN attendu : 403
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ vatRegime: "NORMAL" }),
    });
    // GREEN attendu : 403
    expect(res.status).toBe(403);
  });

  // === Phase 8 : Branding portail (PORT-07) — RED specs ===
  // Ces tests DOIVENT ÉCHOUER : brandColor n'est pas encore géré par PATCH /api/orgs/me/settings
  // (Wave 1, Plan 03) et GET /portal/branding n'est pas encore implémenté.

  it("owner PATCH /api/orgs/me/settings { brandColor: '#4F46E5' } → 200 et persiste (PORT-07)", async () => {
    // RED : brandColor non géré → silencieusement ignoré ou route absente. GREEN : 200 + persisté.
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ brandColor: "#4F46E5" }),
    });
    expect(res.status).toBe(200);

    // Vérifier la persistance via relecture
    const getRes = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "GET",
      headers: { cookie: ownerCookie },
    });
    expect(getRes.status).toBe(200);
    const body = (await getRes.json()) as { brandColor: string };
    expect(body.brandColor).toBe("#4F46E5");
  });

  it("owner PATCH { brandColor: 'red' } → 400 (format hex invalide — CSS injection T-8-pitfall5)", async () => {
    // RED : validation absente → 200 ou route inexistante → 404. GREEN : 400.
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ brandColor: "red" }),
    });
    expect(res.status).toBe(400);
  });

  it("GET /portal/branding (JWT org A) → { orgName, logo, brandColor } de l'org A uniquement (cross-org isolation)", async () => {
    // RED : endpoint inexistant → 404. GREEN : 200 avec branding de l'org A.
    const secret = new TextEncoder().encode(process.env.PORTAL_JWT_SECRET!);
    const jwtA = await new SignJWT({ role: "client", contactId: "dummy", orgId: orgId, scope: "client-portal" })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("1h")
      .sign(secret);

    const res = await fetch(`${app.baseUrl}/portal/branding`, {
      headers: { Authorization: `Bearer ${jwtA}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { orgName: string; logo: string | null; brandColor: string | null };
    expect(typeof body.orgName).toBe("string");
    // brandColor si défini doit matcher le format hex
    if (body.brandColor !== null) {
      expect(body.brandColor).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  });

  // === Phase 3 (FX-01) : identité légale vendeur — owner-only ===

  const LEGAL = {
    siret: "55210055400005",
    legalStreet: "12 rue de la Paix",
    legalPostalCode: "75002",
    legalCity: "Paris",
    legalCountry: "FR",
  };

  it("FX-01 : owner PATCH { siret, legalStreet, legalPostalCode, legalCity, legalCountry } -> 200 + persisté (GET + DB)", async () => {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...LEGAL, siret: "552 100 554 00005" }),
    });
    expect(res.status).toBe(200);
    const patched = (await res.json()) as Record<string, string>;
    expect(patched).toMatchObject(LEGAL);

    const getRes = await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie: ownerCookie } });
    expect(await getRes.json()).toMatchObject(LEGAL);

    const row = await app.basePrisma.organization.findUnique({ where: { id: orgId } });
    expect(row).toMatchObject(LEGAL);
  });

  it("FX-01 : legalCountry en minuscules est normalisé ('de' -> 'DE')", async () => {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ legalCountry: "de" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { legalCountry: string }).legalCountry).toBe("DE");
    // Remettre FR pour ne pas polluer les tests suivants.
    await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ legalCountry: "FR" }),
    });
  });

  it("FX-01 : legalCountry hors ISO-2 ('FRA', 'ZZ9') -> 400", async () => {
    for (const legalCountry of ["FRA", "ZZ9", "1"]) {
      const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ legalCountry }),
      });
      expect(res.status).toBe(400);
    }
  });

  it("FX-01 : siret invalide (9 chiffres / Luhn / non numérique) -> 400, rien de persisté", async () => {
    for (const siret of ["552100554", "55210055400006", "abcdefghijklmn"]) {
      const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ siret }),
      });
      expect(res.status).toBe(400);
    }
    const row = await app.basePrisma.organization.findUnique({ where: { id: orgId } });
    expect((row as { siret: string | null }).siret).toBe(LEGAL.siret);
  });

  it("FX-01 : member non-owner PATCH des champs légaux -> 403 et rien de modifié (T-3-07)", async () => {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: memberCookie },
      body: JSON.stringify({ siret: "73282932000009", legalCity: "Hacked", legalCountry: "US" }),
    });
    expect(res.status).toBe(403);
    const row = await app.basePrisma.organization.findUnique({ where: { id: orgId } });
    expect(row).toMatchObject({ siret: LEGAL.siret, legalCity: LEGAL.legalCity, legalCountry: "FR" });
  });

  it("FX-01 : un member peut LIRE l'identité légale (GET non owner-only)", async () => {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie: memberCookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject(LEGAL);
  });

  it("FX-01 : PATCH légal ne touche pas vatRegime/vatNumber/defaultLocale/brandColor", async () => {
    const before = (await (
      await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie: ownerCookie } })
    ).json()) as Record<string, unknown>;
    await fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ legalCity: "Lyon" }),
    });
    const after = (await (
      await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie: ownerCookie } })
    ).json()) as Record<string, unknown>;
    for (const k of ["vatRegime", "vatNumber", "country", "defaultLocale", "brandColor"]) {
      expect(after[k]).toBe(before[k]);
    }
    expect(after["legalCity"]).toBe("Lyon");
  });

  // === Phase 7 (D-07) : taux de TVA par défaut de l'org — owner-only, borné [0,1], 4 décimales ===

  async function getSettings(cookie: string): Promise<Record<string, unknown>> {
    const res = await fetch(`${app.baseUrl}/api/orgs/me/settings`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  }

  function patchSettings(cookie: string, body: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}/api/orgs/me/settings`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  it("D-07 : GET expose defaultVatRate '0.2000' par défaut (owner et member)", async () => {
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe("0.2000");
    expect((await getSettings(memberCookie))["defaultVatRate"]).toBe("0.2000");
  });

  it("D-07 : owner PATCH { defaultVatRate: 0.055 } -> 200, GET '0.0550', DB = 0.055", async () => {
    const res = await patchSettings(ownerCookie, { defaultVatRate: 0.055 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { defaultVatRate: string }).defaultVatRate).toBe("0.0550");
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe("0.0550");

    const row = (await app.basePrisma.organization.findUnique({ where: { id: orgId } })) as {
      defaultVatRate: { toString(): string };
    };
    expect(row.defaultVatRate.toString()).toBe("0.055");
  });

  it("D-07 : PATCH partiel sans defaultVatRate ne le modifie pas", async () => {
    const before = (await getSettings(ownerCookie))["defaultVatRate"];
    const res = await patchSettings(ownerCookie, { legalCity: "Paris" });
    expect(res.status).toBe(200);
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe(before);
  });

  it("D-07 : owner PATCH { defaultVatRate: 0 } -> 200 et '0.0000' (0 % valide)", async () => {
    const res = await patchSettings(ownerCookie, { defaultVatRate: 0 });
    expect(res.status).toBe(200);
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe("0.0000");
    await patchSettings(ownerCookie, { defaultVatRate: 0.055 });
  });

  it("D-07 : defaultVatRate hors [0,1], > 4 décimales ou non numérique -> 400, valeur inchangée", async () => {
    const before = (await getSettings(ownerCookie))["defaultVatRate"];
    for (const defaultVatRate of [1.5, -0.1, 0.12345, "0.2"]) {
      const res = await patchSettings(ownerCookie, { defaultVatRate });
      expect(res.status, `defaultVatRate=${JSON.stringify(defaultVatRate)}`).toBe(400);
    }
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe(before);
  });

  it("D-07 : member non-owner PATCH { defaultVatRate: 0.1 } -> 403, valeur inchangée (T-07-33)", async () => {
    const before = (await getSettings(ownerCookie))["defaultVatRate"];
    const res = await patchSettings(memberCookie, { defaultVatRate: 0.1 });
    expect(res.status).toBe(403);
    expect((await getSettings(ownerCookie))["defaultVatRate"]).toBe(before);
  });

  // === v1.3 (D-08) : email de contact public de l'agence — owner-only, vide -> null ===

  it("D-08 : GET expose contactEmail null par défaut", async () => {
    expect((await getSettings(ownerCookie))["contactEmail"]).toBeNull();
  });

  it("D-08 : owner PATCH { contactEmail } -> 200 et GET le renvoie", async () => {
    const res = await patchSettings(ownerCookie, { contactEmail: "contact@agence.fr" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { contactEmail: string }).contactEmail).toBe("contact@agence.fr");
    expect((await getSettings(ownerCookie))["contactEmail"]).toBe("contact@agence.fr");
  });

  it("D-08 : PATCH partiel sans contactEmail ne le modifie pas", async () => {
    await patchSettings(ownerCookie, { contactEmail: "contact@agence.fr" });
    expect((await patchSettings(ownerCookie, { legalCity: "Paris" })).status).toBe(200);
    expect((await getSettings(ownerCookie))["contactEmail"]).toBe("contact@agence.fr");
  });

  it("D-08 : contactEmail '' ou null -> efface (null)", async () => {
    for (const cleared of ["", null]) {
      await patchSettings(ownerCookie, { contactEmail: "contact@agence.fr" });
      const res = await patchSettings(ownerCookie, { contactEmail: cleared });
      expect(res.status).toBe(200);
      expect((await getSettings(ownerCookie))["contactEmail"]).toBeNull();
    }
  });

  it("D-08 : contactEmail invalide ou > 254 caractères -> 400, valeur inchangée", async () => {
    await patchSettings(ownerCookie, { contactEmail: "contact@agence.fr" });
    for (const contactEmail of ["pas-un-email", `${"a".repeat(250)}@x.fr`]) {
      const res = await patchSettings(ownerCookie, { contactEmail });
      expect(res.status, contactEmail).toBe(400);
    }
    expect((await getSettings(ownerCookie))["contactEmail"]).toBe("contact@agence.fr");
  });

  it("D-08 : member non-owner PATCH { contactEmail } -> 403, valeur inchangée (T-01-35)", async () => {
    await patchSettings(ownerCookie, { contactEmail: "contact@agence.fr" });
    const res = await patchSettings(memberCookie, { contactEmail: "pirate@evil.test" });
    expect(res.status).toBe(403);
    expect((await getSettings(ownerCookie))["contactEmail"]).toBe("contact@agence.fr");
  });

  // === v1.3 02-03 : identité légale de la réforme (SIRET, option débits, catégorie, routage) ===

  async function dbOrg(): Promise<Record<string, unknown>> {
    return (await app.basePrisma.organization.findUnique({ where: { id: orgId } })) as Record<string, unknown>;
  }

  it("D-02 : un SIRET hérité à 9 chiffres est renvoyé tel quel par GET", async () => {
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { siret: "552100554" } as never });
    expect((await getSettings(ownerCookie))["siret"]).toBe("552100554");
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { siret: LEGAL.siret } as never });
  });

  it("D-01 : GET expose siret, vatOnDebits, defaultOperationCategory, routingAddress (défauts)", async () => {
    const s = await getSettings(ownerCookie);
    expect(s["siret"]).toBe(LEGAL.siret);
    expect(s["vatOnDebits"]).toBe(false);
    expect(s["defaultOperationCategory"]).toBe("SERVICES");
    expect(s["routingAddress"]).toBeNull();
  });

  it("D-08 : vatOnDebits true en NORMAL -> 200 ; en FRANCHISE -> 400 ; PATCH conjoint NORMAL+true -> 200", async () => {
    expect((await patchSettings(ownerCookie, { vatRegime: "NORMAL" })).status).toBe(200);
    expect((await patchSettings(ownerCookie, { vatOnDebits: true })).status).toBe(200);
    expect((await getSettings(ownerCookie))["vatOnDebits"]).toBe(true);

    await patchSettings(ownerCookie, { vatRegime: "FRANCHISE" });
    const refused = await patchSettings(ownerCookie, { vatOnDebits: true });
    expect(refused.status).toBe(400);

    const joint = await patchSettings(ownerCookie, { vatRegime: "NORMAL", vatOnDebits: true });
    expect(joint.status).toBe(200);
    expect((await getSettings(ownerCookie))["vatOnDebits"]).toBe(true);
  });

  it("D-09 : passer le régime à FRANCHISE ou INTRACOM remet vatOnDebits à false", async () => {
    for (const regime of ["FRANCHISE", "INTRACOM"]) {
      await patchSettings(ownerCookie, { vatRegime: "NORMAL", vatOnDebits: true });
      expect((await patchSettings(ownerCookie, { vatRegime: regime })).status).toBe(200);
      expect((await dbOrg())["vatOnDebits"]).toBe(false);
    }
  });

  it("owner PATCH defaultOperationCategory GOODS -> 200 ; 'OTHER' -> 400", async () => {
    expect((await patchSettings(ownerCookie, { defaultOperationCategory: "GOODS" })).status).toBe(200);
    expect((await getSettings(ownerCookie))["defaultOperationCategory"]).toBe("GOODS");
    expect((await patchSettings(ownerCookie, { defaultOperationCategory: "OTHER" })).status).toBe(400);
    expect((await dbOrg())["defaultOperationCategory"]).toBe("GOODS");
    await patchSettings(ownerCookie, { defaultOperationCategory: "SERVICES" });
  });

  it("D-10 : routingAddress préfixée par le SIREN -> 200 ; autre SIREN / ':' / trop long -> 400 ; '' -> null", async () => {
    expect((await patchSettings(ownerCookie, { routingAddress: "552100554_55210055400005" })).status).toBe(200);
    expect((await dbOrg())["routingAddress"]).toBe("552100554_55210055400005");

    for (const routingAddress of [
      "732829320_X",
      "iso6523-actorid-upis::0225:552100554",
      `552100554_${"a".repeat(120)}`,
      "552100554_a_b_c",
    ]) {
      const res = await patchSettings(ownerCookie, { routingAddress });
      expect(res.status, routingAddress).toBe(400);
    }
    expect((await dbOrg())["routingAddress"]).toBe("552100554_55210055400005");

    expect((await patchSettings(ownerCookie, { routingAddress: "" })).status).toBe(200);
    expect((await dbOrg())["routingAddress"]).toBeNull();
  });

  it("D-10 : changer le SIRET vers un autre SIREN invalide une surcharge de routage existante -> 400", async () => {
    await patchSettings(ownerCookie, { routingAddress: "552100554_X" });
    const res = await patchSettings(ownerCookie, { siret: "73282932000074" });
    expect(res.status).toBe(400);
    expect((await dbOrg())["siret"]).toBe(LEGAL.siret);
    await patchSettings(ownerCookie, { routingAddress: null });
  });

  it("D-10 : routingAddress sans SIRET en base -> 400", async () => {
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { siret: null } as never });
    expect((await patchSettings(ownerCookie, { routingAddress: "552100554_X" })).status).toBe(400);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { siret: LEGAL.siret } as never });
  });

  it("null : PATCH { vatOnDebits | defaultOperationCategory | siret: null } -> 400, base inchangée", async () => {
    const before = await dbOrg();
    for (const body of [{ vatOnDebits: null }, { defaultOperationCategory: null }, { siret: null }]) {
      const res = await patchSettings(ownerCookie, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const after = await dbOrg();
    for (const k of ["siret", "vatOnDebits", "defaultOperationCategory"]) {
      expect(after[k]).toEqual(before[k]);
    }
  });

  // WR-03 : la lecture, la validation et l'écriture sont sérialisées par un verrou de ligne. Test probabiliste
  // contre une régression (la course n'est pas déclenchable de façon déterministe) ; les cas séquentiels sont
  // couverts par les tests D-10 ci-dessus. Sérialisé, exactement un des deux PATCH passe et l'autre est refusé.
  it("WR-03 : PATCH concurrents { siret autre SIREN } et { routingAddress } -> un 200 et un 400, jamais d'incohérence", async () => {
    const OTHER_SIRET = "73282932000074";
    for (let round = 0; round < 6; round++) {
      await app.basePrisma.organization.update({
        where: { id: orgId },
        data: { siret: LEGAL.siret, routingAddress: null } as never,
      });
      const results = await Promise.all([
        patchSettings(ownerCookie, { siret: OTHER_SIRET }),
        patchSettings(ownerCookie, { routingAddress: "552100554_RACE" }),
      ]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses, `round ${round}`).toEqual([200, 400]);
      const row = await dbOrg();
      const routing = row["routingAddress"] as string | null;
      expect(routing === null || routing.startsWith((row["siret"] as string).slice(0, 9)), `round ${round}`).toBe(true);
    }
    await app.basePrisma.organization.update({
      where: { id: orgId },
      data: { siret: LEGAL.siret, routingAddress: null } as never,
    });
  });

  it("WR-01 : PATCH { country | legalCountry | vatRegime | defaultLocale | defaultVatRate: null } -> 400 (colonnes NOT NULL), base inchangée", async () => {
    const before = await dbOrg();
    const bodies = [
      { country: null },
      { legalCountry: null },
      { vatRegime: null },
      { defaultLocale: null },
      { defaultVatRate: null },
    ];
    for (const body of bodies) {
      const res = await patchSettings(ownerCookie, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const after = await dbOrg();
    for (const k of ["country", "legalCountry", "vatRegime", "defaultLocale", "defaultVatRate"]) {
      expect(after[k]).toEqual(before[k]);
    }
  });

  it("T-02-11 : member non-owner PATCH siret / vatOnDebits / defaultOperationCategory / routingAddress -> 403, rien modifié", async () => {
    const before = await dbOrg();
    for (const body of [
      { siret: "73282932000074" },
      { vatOnDebits: true },
      { defaultOperationCategory: "GOODS" },
      { routingAddress: "552100554_HACK" },
    ]) {
      const res = await patchSettings(memberCookie, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
    const after = await dbOrg();
    for (const k of ["siret", "vatOnDebits", "defaultOperationCategory", "routingAddress"]) {
      expect(after[k]).toEqual(before[k]);
    }
  });
});
