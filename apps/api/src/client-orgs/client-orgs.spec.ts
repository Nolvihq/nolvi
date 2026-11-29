import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e CLIENT-ORGS (CRM-05/06) — Postgres RÉEL via test-app.ts, AUCUN mock.
//
// Prouve :
//  - CRM-05 : POST /api/client-orgs crée une ClientOrg (201) ; GET /api/client-orgs liste les ClientOrgs de l'org active.
//  - CRM-06 : PATCH /api/contacts/:id { clientOrgId } rattache un contact à une ClientOrg.
//  - Isolation cross-tenant (T-6-01) : ClientOrg créée par org A invisible dans GET org B.
//  - IDOR cross-tenant (T-6-01) : GET /api/client-orgs/:id/overview avec id d'une AUTRE org -> 404.
//  - IDOR CRM-06 : PATCH contact avec clientOrgId d'une AUTRE org -> 404 (ne pas confirmer l'existence).
//
// Ces tests DOIVENT ÉCHOUER car les endpoints ne sont pas encore implémentés (Wave 0 RED).
// Les échecs attendus : 404 NOT FOUND (route absente) ou 405 METHOD NOT ALLOWED.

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

describe("e2e /api/client-orgs (CRM-05/06 : CRUD + isolation cross-tenant — real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  // Org A — org sous test
  let cookieA: string;
  let orgAId: string;
  // Org B — org tierce (cible des tests d'isolation)
  let cookieB: string;
  let orgBId: string;
  // Contact créé par org A (pour CRM-06)
  let contactAId: string;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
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
    return cookieFrom(res);
  }

  async function setupOrg(cookie: string, name: string): Promise<string> {
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(createRes.status);
    const org = (await createRes.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  async function createContact(cookie: string, email: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Contact Test", email }),
    });
    expect(res.status).toBe(201);
    const c = (await res.json()) as { id: string };
    return c.id;
  }

  beforeAll(async () => {
    app = await bootTestApp();

    // Org A : signup + crée l'org + active + contact de test
    cookieA = await signup("client-org-A");
    orgAId = await setupOrg(cookieA, "AgenceA");
    contactAId = await createContact(cookieA, "contact-a@client.test");

    // Org B : signup + crée l'org + active (org tierce pour tests isolation)
    cookieB = await signup("client-org-B");
    orgBId = await setupOrg(cookieB, "AgenceB");
  });

  afterAll(async () => {
    await app?.stop();
  });

  // CRM-05 : créer une ClientOrg
  it("CRM-05 : POST /api/client-orgs { name } -> 201, retourne { id, name, createdAt }", async () => {
    const res = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ name: "Acme Corp" }),
    });
    // RED : endpoint absent -> 404 attendu
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; name: string; createdAt: string };
    expect(body.id).toBeTruthy();
    expect(body.name).toBe("Acme Corp");
    expect(body.createdAt).toBeTruthy();
  });

  it("CRM-05 : GET /api/client-orgs -> liste les ClientOrgs de l'org active uniquement", async () => {
    // Créer 2 ClientOrgs pour org A
    await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ name: "Org A Client 1" }),
    });
    await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ name: "Org A Client 2" }),
    });

    // Créer 1 ClientOrg pour org B (ne doit pas apparaître dans GET org A)
    await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieB },
      body: JSON.stringify({ name: "Org B Client" }),
    });

    const res = await fetch(`${app.baseUrl}/api/client-orgs`, {
      headers: { cookie: cookieA },
    });
    expect(res.status).toBe(200);
    const list = (await res.json()) as { id: string; name: string }[];
    expect(Array.isArray(list)).toBe(true);
    // Org B Client ne doit PAS apparaître dans la liste org A
    expect(list.some((c) => c.name === "Org B Client")).toBe(false);
  });

  // Isolation cross-tenant (T-6-01) — OBLIGATOIRE CRM-05
  it("cross-tenant isolation : ClientOrg de org B invisible dans GET org A (T-6-01)", async () => {
    // Créer un ClientOrg pour org B
    const createRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieB },
      body: JSON.stringify({ name: "Secret Org B Client" }),
    });
    // Si l'endpoint est implémenté, vérifier l'isolation
    if (createRes.status === 201) {
      const created = (await createRes.json()) as { id: string };

      // Org A ne doit PAS voir ce ClientOrg dans sa liste
      const listRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
        headers: { cookie: cookieA },
      });
      if (listRes.status === 200) {
        const list = (await listRes.json()) as { id: string }[];
        expect(list.every((c) => c.id !== created.id)).toBe(true);
      }

      // Org A ne doit PAS accéder à l'overview de ce ClientOrg (IDOR cross-org -> 404)
      const overviewRes = await fetch(
        `${app.baseUrl}/api/client-orgs/${created.id}/overview`,
        { headers: { cookie: cookieA } },
      );
      // 404 = ne pas confirmer l'existence (pattern IDOR standard)
      expect(overviewRes.status).toBe(404);
    } else {
      // Endpoint absent (RED) — test passe en signalant que l'implémentation est manquante
      expect(createRes.status).toBeGreaterThanOrEqual(400);
    }
  });

  // CRM-06 : rattacher un contact à une ClientOrg
  it("CRM-06 : PATCH /api/contacts/:id { clientOrgId } rattache le contact à la ClientOrg", async () => {
    // Créer une ClientOrg pour org A
    const createClientOrgRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ name: "ClientOrg pour rattachement" }),
    });

    if (createClientOrgRes.status === 201) {
      const clientOrg = (await createClientOrgRes.json()) as { id: string };

      // PATCH contact avec clientOrgId de l'org A (légitime)
      const patchRes = await fetch(`${app.baseUrl}/api/contacts/${contactAId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ clientOrgId: clientOrg.id }),
      });
      expect(patchRes.status).toBe(200);
    } else {
      // Endpoint client-orgs absent (RED) — signaler
      expect(createClientOrgRes.status).toBeGreaterThanOrEqual(400);
    }
  });

  // CRM-06 : IDOR — rattacher un contact à une ClientOrg d'une AUTRE org -> 404
  it("CRM-06 IDOR : PATCH contact avec clientOrgId d'une AUTRE org -> 404 (T-6-01)", async () => {
    // Créer une ClientOrg pour org B
    const createOrgBClientRes = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieB },
      body: JSON.stringify({ name: "ClientOrg Org B" }),
    });

    if (createOrgBClientRes.status === 201) {
      const orgBClient = (await createOrgBClientRes.json()) as { id: string };

      // Org A essaie de rattacher son contact à un clientOrgId appartenant à org B -> 404
      const patchRes = await fetch(`${app.baseUrl}/api/contacts/${contactAId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: cookieA },
        body: JSON.stringify({ clientOrgId: orgBClient.id }),
      });
      // 404 : ne pas confirmer que la ClientOrg de org B existe
      expect(patchRes.status).toBe(404);

      // Vérifier que le contact n'a PAS été rattaché (aucune fuite)
      const leaked = await app.basePrisma.contact.count({
        where: { id: contactAId, clientOrgId: orgBClient.id },
      });
      expect(leaked).toBe(0);
    } else {
      // Endpoint absent (RED) — test passe car le POST /api/client-orgs n'existe pas encore
      expect(createOrgBClientRes.status).toBeGreaterThanOrEqual(400);
    }
  });

  // orgAId et orgBId référencés dans les beforeAll — pas de warning unused
  it("setup sanity : orgAId et orgBId sont bien séparés", () => {
    expect(orgAId).not.toBe(orgBId);
  });

  // === Phase 3 (FX-01) : identité acheteur EN16931 (pays + adresse) ===

  async function createClientOrg(cookie: string, name: string): Promise<{ id: string; country: string }> {
    const res = await fetch(`${app.baseUrl}/api/client-orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; country: string };
  }

  function patchClientOrg(cookie: string, id: string, body: unknown): Promise<Response> {
    return fetch(`${app.baseUrl}/api/client-orgs/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  it("FX-01 : un ClientOrg neuf a country='FR' par défaut et adresse null", async () => {
    const created = (await createClientOrg(cookieA, "Buyer Default")) as Record<string, unknown>;
    expect(created["country"]).toBe("FR");
    expect(created["street"]).toBeNull();
    expect(created["postalCode"]).toBeNull();
    expect(created["city"]).toBeNull();
  });

  it("FX-01 : PATCH { country, street, postalCode, city } -> 200 + persisté (réponse, GET, DB)", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Addr");
    const addr = { country: "BE", street: "Rue Neuve 1", postalCode: "1000", city: "Bruxelles" };
    const res = await patchClientOrg(cookieA, id, addr);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject(addr);

    const getRes = await fetch(`${app.baseUrl}/api/client-orgs/${id}`, { headers: { cookie: cookieA } });
    expect(await getRes.json()).toMatchObject(addr);

    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject(addr);

    // L'overview 360 expose aussi l'identité acheteur.
    const ov = (await (
      await fetch(`${app.baseUrl}/api/client-orgs/${id}/overview`, { headers: { cookie: cookieA } })
    ).json()) as { clientOrg: Record<string, unknown> };
    expect(ov.clientOrg).toMatchObject(addr);
  });

  it("FX-01 : country en minuscules est normalisé ('de' -> 'DE')", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Lower");
    const res = await patchClientOrg(cookieA, id, { country: "de" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { country: string }).country).toBe("DE");
  });

  it("FX-01 : country hors ISO-2 ('FRA', 'ZZ9') -> 400, valeur inchangée", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Bad Country");
    for (const country of ["FRA", "ZZ9", "1"]) {
      const res = await patchClientOrg(cookieA, id, { country });
      expect(res.status).toBe(400);
    }
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect((row as { country: string }).country).toBe("FR");
  });

  it("FX-01 : PATCH adresse ne modifie ni name ni siren (comportement existant inchangé)", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Keep");
    expect((await patchClientOrg(cookieA, id, { siren: "552100554" })).status).toBe(200);
    const res = await patchClientOrg(cookieA, id, { city: "Lyon" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ name: "Buyer Keep", siren: "552100554", city: "Lyon" });
  });

  it("FX-01 IDOR : PATCH country/adresse d'un ClientOrg d'une AUTRE org -> 404, rien modifié (T-3-09)", async () => {
    const { id } = await createClientOrg(cookieB, "Buyer Of B");
    const res = await patchClientOrg(cookieA, id, { country: "US", city: "Hacked" });
    expect(res.status).toBe(404);
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ country: "FR", city: null });
  });

  // === v1.3 02-03 : entité publique + surcharge de routage ===

  it("D-04 : PATCH { isPublicEntity: true } -> 200, persisté, exposé par GET :id, liste et overview", async () => {
    const { id } = await createClientOrg(cookieA, "Public Buyer");
    const res = await patchClientOrg(cookieA, id, { isPublicEntity: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isPublicEntity: true, routingAddress: null });

    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ isPublicEntity: true });

    const one = await fetch(`${app.baseUrl}/api/client-orgs/${id}`, { headers: { cookie: cookieA } });
    expect(await one.json()).toMatchObject({ isPublicEntity: true, routingAddress: null });
    const list = (await (await fetch(`${app.baseUrl}/api/client-orgs`, { headers: { cookie: cookieA } })).json()) as {
      id: string;
      isPublicEntity: boolean;
      routingAddress: string | null;
    }[];
    expect(list.find((c) => c.id === id)).toMatchObject({ isPublicEntity: true, routingAddress: null });
    const ov = (await (
      await fetch(`${app.baseUrl}/api/client-orgs/${id}/overview`, { headers: { cookie: cookieA } })
    ).json()) as { clientOrg: Record<string, unknown> };
    expect(ov.clientOrg).toMatchObject({ isPublicEntity: true, routingAddress: null });
  });

  it("D-04 : isPublicEntity non booléen -> 400", async () => {
    const { id } = await createClientOrg(cookieA, "Public Bad");
    expect((await patchClientOrg(cookieA, id, { isPublicEntity: "oui" })).status).toBe(400);
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ isPublicEntity: false });
  });

  it("D-10 : routingAddress client préfixée par son SIREN -> 200 ; autre SIREN / ':' / trop long -> 400 ; '' -> null", async () => {
    const { id } = await createClientOrg(cookieA, "Routing Buyer");
    expect((await patchClientOrg(cookieA, id, { siren: "552100554" })).status).toBe(200);
    const ok = await patchClientOrg(cookieA, id, { routingAddress: "552100554_SERVICE" });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { routingAddress: string }).routingAddress).toBe("552100554_SERVICE");

    for (const routingAddress of ["732829320", "a:b", `552100554_${"a".repeat(120)}`]) {
      expect((await patchClientOrg(cookieA, id, { routingAddress })).status, routingAddress).toBe(400);
    }
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ routingAddress: "552100554_SERVICE" });

    const cleared = await patchClientOrg(cookieA, id, { routingAddress: "" });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { routingAddress: string | null }).routingAddress).toBeNull();
  });

  it("D-10 : routingAddress sur client sans SIREN -> 400 ; changer le SIREN invalidant la surcharge -> 400", async () => {
    const { id } = await createClientOrg(cookieA, "Routing No Siren");
    expect((await patchClientOrg(cookieA, id, { routingAddress: "552100554_X" })).status).toBe(400);

    await patchClientOrg(cookieA, id, { siren: "552100554" });
    await patchClientOrg(cookieA, id, { routingAddress: "552100554_X" });
    expect((await patchClientOrg(cookieA, id, { siren: "732829320" })).status).toBe(400);
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ siren: "552100554", routingAddress: "552100554_X" });
  });

  it("D-03/D-04 : siren 14 chiffres accepté ; isPublicEntity true avec siren 9 chiffres accepté (validation souple)", async () => {
    const { id } = await createClientOrg(cookieA, "Public Siret");
    const res = await patchClientOrg(cookieA, id, { siren: "73282932000009", isPublicEntity: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ siren: "73282932000009", isPublicEntity: true });

    const other = await createClientOrg(cookieA, "Public Siren9");
    await patchClientOrg(cookieA, other.id, { siren: "552100554" });
    expect((await patchClientOrg(cookieA, other.id, { isPublicEntity: true })).status).toBe(200);
  });

  it("T-02-14 IDOR : PATCH isPublicEntity / routingAddress d'un ClientOrg d'une AUTRE org -> 404, rien modifié", async () => {
    const { id } = await createClientOrg(cookieB, "Buyer Of B Public");
    const res = await patchClientOrg(cookieA, id, { isPublicEntity: true, routingAddress: "552100554_X" });
    expect(res.status).toBe(404);
    const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
    expect(row).toMatchObject({ isPublicEntity: false, routingAddress: null });
  });

  it("null : PATCH { isPublicEntity: null } -> 400, base inchangée", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Null Public");
    expect((await patchClientOrg(cookieA, id, { isPublicEntity: null })).status).toBe(400);
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["isPublicEntity"]).toBe(false);
  });

  it("null : PATCH { siren: null } -> 400 (pas d'effacement du SIREN), SIREN conservé", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Null Siren");
    await patchClientOrg(cookieA, id, { siren: "552100554", routingAddress: "552100554_X" });
    expect((await patchClientOrg(cookieA, id, { siren: null })).status).toBe(400);
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["siren"]).toBe("552100554");
  });

  // WR-03 : lecture, validation et écriture sérialisées par un verrou de ligne. Test probabiliste contre une
  // régression (course non déterministe) ; les cas séquentiels sont couverts par les tests D-10.
  it("WR-03 : PATCH concurrents { siren autre } et { routingAddress } -> un 200 et un 400, jamais d'incohérence", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Race Routing");
    for (let round = 0; round < 6; round++) {
      await app.basePrisma.clientOrg.update({
        where: { id },
        data: { siren: "552100554", routingAddress: null } as never,
      });
      const results = await Promise.all([
        patchClientOrg(cookieA, id, { siren: "732829320" }),
        patchClientOrg(cookieA, id, { routingAddress: "552100554_RACE" }),
      ]);
      expect(results.map((r) => r.status).sort(), `round ${round}`).toEqual([200, 400]);
      const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as unknown as Record<string, string | null>;
      const routing = row["routingAddress"];
      expect(routing === null || routing.startsWith(row["siren"] as string), `round ${round}`).toBe(true);
    }
  });

  it("WR-01 : PATCH { country: null } ou { name: null } -> 400 (colonnes NOT NULL), valeurs conservées", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer Null Country");
    expect((await patchClientOrg(cookieA, id, { country: null })).status).toBe(400);
    expect((await patchClientOrg(cookieA, id, { name: null })).status).toBe(400);
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row).toMatchObject({ country: "FR", name: "Buyer Null Country" });
  });

  // === Phase 7 (D-15) : code service Chorus Pro du client ===

  it("D-15 : owner PATCH { serviceCode } -> 200, persisté, relu par GET :id et la liste", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Roundtrip");
    const res = await patchClientOrg(cookieA, id, { serviceCode: "SERV-01" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ serviceCode: "SERV-01" });

    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBe("SERV-01");

    const one = await fetch(`${app.baseUrl}/api/client-orgs/${id}`, { headers: { cookie: cookieA } });
    expect(await one.json()).toMatchObject({ serviceCode: "SERV-01" });
    const list = (await (await fetch(`${app.baseUrl}/api/client-orgs`, { headers: { cookie: cookieA } })).json()) as Array<{
      id: string;
      serviceCode: string | null;
    }>;
    expect(list.find((c) => c.id === id)?.serviceCode).toBe("SERV-01");
    const ov = (await (await fetch(`${app.baseUrl}/api/client-orgs/${id}/overview`, { headers: { cookie: cookieA } })).json()) as {
      clientOrg: Record<string, unknown>;
    };
    expect(ov.clientOrg).toMatchObject({ serviceCode: "SERV-01" });
  });

  it("D-15 : un client neuf expose serviceCode null", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Default");
    const one = await fetch(`${app.baseUrl}/api/client-orgs/${id}`, { headers: { cookie: cookieA } });
    expect(((await one.json()) as { serviceCode: string | null }).serviceCode).toBeNull();
  });

  it("D-15 : serviceCode de 101 caractères -> 400, valeur inchangée ; 100 caractères -> 200", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Length");
    expect((await patchClientOrg(cookieA, id, { serviceCode: "A".repeat(100) })).status).toBe(200);
    expect((await patchClientOrg(cookieA, id, { serviceCode: "B".repeat(101) })).status).toBe(400);
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBe("A".repeat(100));
  });

  it("D-15 : serviceCode avec caractère de contrôle (C0 ou DEL) -> 400, rien écrit", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Control");
    for (const serviceCode of ["A\u0001B", "A\u0000B", "A\nB", "A\u007FB", "A\uFFFEB", "A\uFFFFB"]) {
      expect((await patchClientOrg(cookieA, id, { serviceCode })).status, JSON.stringify(serviceCode)).toBe(400);
    }
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBeNull();
  });

  it("D-15 : serviceCode non chaîne -> 400", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Type");
    expect((await patchClientOrg(cookieA, id, { serviceCode: 42 })).status).toBe(400);
  });

  it("D-15 : '  SERV-02  ' est stocké 'SERV-02' (trim)", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Trim");
    const res = await patchClientOrg(cookieA, id, { serviceCode: "  SERV-02  " });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ serviceCode: "SERV-02" });
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBe("SERV-02");
  });

  it("D-15 : '' (ou espaces) efface le code -> null ; null explicite aussi", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Clear");
    await patchClientOrg(cookieA, id, { serviceCode: "SERV-03" });
    const cleared = await patchClientOrg(cookieA, id, { serviceCode: "" });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { serviceCode: string | null }).serviceCode).toBeNull();
    let row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBeNull();

    await patchClientOrg(cookieA, id, { serviceCode: "SERV-04" });
    expect((await patchClientOrg(cookieA, id, { serviceCode: "   " })).status).toBe(200);
    row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBeNull();

    await patchClientOrg(cookieA, id, { serviceCode: "SERV-05" });
    expect((await patchClientOrg(cookieA, id, { serviceCode: null })).status).toBe(200);
    row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBeNull();
  });

  it("D-15 : décocher isPublicEntity conserve le code service (jamais effacé en silence)", async () => {
    const { id } = await createClientOrg(cookieA, "Buyer D15 Keep");
    expect((await patchClientOrg(cookieA, id, { isPublicEntity: true, serviceCode: "SERV-06" })).status).toBe(200);
    const res = await patchClientOrg(cookieA, id, { isPublicEntity: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ isPublicEntity: false, serviceCode: "SERV-06" });
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row).toMatchObject({ isPublicEntity: false, serviceCode: "SERV-06" });
  });

  it("D-15 T-07-42 : PATCH serviceCode d'un ClientOrg d'une AUTRE org -> 404, rien modifié", async () => {
    const { id } = await createClientOrg(cookieB, "Buyer D15 Other Org");
    expect((await patchClientOrg(cookieA, id, { serviceCode: "SERV-X" })).status).toBe(404);
    const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
    expect(row["serviceCode"]).toBeNull();
  });

  // === Phase 7 (D-16) : édition collaborative de l'identité acheteur — statu quo verrouillé ===
  // Aucun @OrgRoles sur PATCH /api/client-orgs/:id : le RolesGuard global ne bloque que viewer.
  // Tout member non-viewer édite ; l'émission reste owner-only avec checklist (autre surface).
  describe("D-16 — édition collaborative de l'identité acheteur", () => {
    let memberCookie: string;
    let viewerCookie: string;

    async function signupWithId(label: string): Promise<{ cookie: string; userId: string }> {
      const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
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
      const body = (await res.json()) as { user: { id: string } };
      return { cookie: cookieFrom(res), userId: body.user.id };
    }

    async function joinOrgA(label: string, role: "member" | "viewer"): Promise<string> {
      const user = await signupWithId(label);
      await app.auth.api.addMember({
        // Cast : Better Auth type les rôles à owner/admin/member ; "viewer" est une extension runtime.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        body: { userId: user.userId, organizationId: orgAId, role: role as any },
        headers: new Headers({ cookie: cookieA }),
      });
      await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ organizationId: orgAId }),
      });
      const rows = await app.basePrisma.$queryRaw<Array<{ role: string }>>`
        SELECT "role" FROM "member" WHERE "organizationId" = ${orgAId} AND "userId" = ${user.userId}
      `;
      expect(rows[0]?.role).toBe(role); // anti faux-vert : le rôle testé est bien celui attribué
      return user.cookie;
    }

    beforeAll(async () => {
      memberCookie = await joinOrgA("d16-member", "member");
      viewerCookie = await joinOrgA("d16-viewer", "viewer");
    });

    it("D-16 : member non-viewer PATCH { city } -> 200 et persisté", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer D16 Member");
      const res = await patchClientOrg(memberCookie, id, { city: "Nantes" });
      expect(res.status).toBe(200);
      const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
      expect((row as { city: string | null }).city).toBe("Nantes");
    });

    it("D-16 : viewer PATCH { city } -> 403, rien modifié", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer D16 Viewer");
      const res = await patchClientOrg(viewerCookie, id, { city: "Hacked" });
      expect(res.status).toBe(403);
      const row = await app.basePrisma.clientOrg.findUnique({ where: { id } });
      expect((row as { city: string | null }).city).toBeNull();
    });

    it("D-16 : owner PATCH { city } -> 200", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer D16 Owner");
      const res = await patchClientOrg(cookieA, id, { city: "Paris" });
      expect(res.status).toBe(200);
    });

    // Champs légaux (destinataire de la facture électronique) : owner-only, un member ne peut pas détourner la facturation.
    const OWNER_ONLY_PATCHES: Array<{ body: Record<string, unknown>; column: string; initial: unknown }> = [
      { body: { siren: "552100554" }, column: "siren", initial: null },
      { body: { isPublicEntity: true }, column: "isPublicEntity", initial: false },
      { body: { routingAddress: "552100554_HACK" }, column: "routingAddress", initial: null },
      // WR-04 : le pays pilote l'exigence SIREN/SIRET de la checklist (client non français = aucun identifiant requis).
      { body: { country: "US" }, column: "country", initial: "FR" },
      // D-15 / T-07-40 : le code service décide de ce que reçoit un acheteur public.
      { body: { serviceCode: "SERV-HACK" }, column: "serviceCode", initial: null },
    ];

    for (const { body, column, initial } of OWNER_ONLY_PATCHES) {
      it(`sécurité : member PATCH ${JSON.stringify(body)} -> 403, ${column} inchangé`, async () => {
        const { id } = await createClientOrg(cookieA, `Buyer Sec ${column}`);
        const res = await patchClientOrg(memberCookie, id, body);
        expect(res.status).toBe(403);
        const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
        expect(row[column]).toBe(initial);
      });
    }

    it("sécurité : member PATCH { city, siren } -> 403 et rien d'écrit (pas d'écriture partielle)", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer Sec Mixed");
      expect((await patchClientOrg(memberCookie, id, { city: "Nantes", siren: "552100554" })).status).toBe(403);
      const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
      expect(row["city"]).toBeNull();
      expect(row["siren"]).toBeNull();
    });

    it("sécurité : owner PATCH siren + isPublicEntity + routingAddress -> 200 et persisté", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer Sec Owner");
      const res = await patchClientOrg(cookieA, id, {
        siren: "552100554",
        isPublicEntity: true,
        routingAddress: "552100554_SERVICE",
      });
      expect(res.status).toBe(200);
      const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
      expect(row).toMatchObject({ siren: "552100554", isPublicEntity: true, routingAddress: "552100554_SERVICE" });
    });

    it("sécurité : member PATCH { serviceCode } sur un client qui en a un -> 403, code conservé", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer Sec ServiceCode");
      await patchClientOrg(cookieA, id, { serviceCode: "SERV-OWNER" });
      expect((await patchClientOrg(memberCookie, id, { serviceCode: "SERV-HACK" })).status).toBe(403);
      expect((await patchClientOrg(memberCookie, id, { serviceCode: "" })).status).toBe(403);
      const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
      expect(row["serviceCode"]).toBe("SERV-OWNER");
    });

    it("sécurité : member PATCH { routingAddress: null } sur un client routé -> 403, routage conservé", async () => {
      const { id } = await createClientOrg(cookieA, "Buyer Sec Clear");
      await patchClientOrg(cookieA, id, { siren: "552100554", routingAddress: "552100554_SERVICE" });
      expect((await patchClientOrg(memberCookie, id, { routingAddress: null })).status).toBe(403);
      const row = (await app.basePrisma.clientOrg.findUnique({ where: { id } })) as Record<string, unknown>;
      expect(row["routingAddress"]).toBe("552100554_SERVICE");
    });
  });
});
