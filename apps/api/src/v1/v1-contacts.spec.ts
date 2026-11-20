import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, ISSUABLE_SIRET } from "../test-helpers/legal-fixtures";

// e2e POST /api/v1/contacts — pousser un lead (clé ksl_live_) puis créer un deal avec l'id renvoyé.
//
// Prouve : création (201) / re-push dédoublonné (200), rattachement ClientOrg par SIREN, non-écrasement,
// concurrence, isolation entre orgs, enveloppe 401 / 400. Postgres réel via bootTestApp.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

interface PushBody {
  success: boolean;
  data: {
    id: string;
    name: string;
    email: string;
    organizationName: string | null;
    clientOrgId: string | null;
    created: boolean;
  };
  error?: { code: string; message: string };
}

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e POST /api/v1/contacts (push d'un lead)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookieA: string;
  let keyA: string;
  let cookieB: string;
  let keyB: string;
  const sfx = Date.now();
  const em = (tag: string): string => `${tag}-${sfx}@push.test`;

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

  async function generateApiKey(cookie: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/settings/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "test-key" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { key: string };
    return body.key;
  }

  async function push(key: string, body: unknown): Promise<{ status: number; json: PushBody }> {
    const res = await fetch(`${app.baseUrl}/api/v1/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as PushBody };
  }

  interface ClientOrgView {
    id: string;
    name: string;
    siren: string | null;
    city: string | null;
  }

  async function getJson<T>(cookie: string, path: string): Promise<T> {
    const res = await fetch(`${app.baseUrl}${path}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  }

  const clientOrgsOf = (cookie: string): Promise<ClientOrgView[]> =>
    getJson<ClientOrgView[]>(cookie, "/api/client-orgs");
  const contactsOf = (cookie: string): Promise<Array<{ id: string; email: string }>> =>
    getJson(cookie, "/api/contacts");

  beforeAll(async () => {
    // process.env fuit d'un fichier spec à l'autre (singleFork) : v1-deals.spec.ts pose "5".
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();
    cookieA = await signup("v1contacts-A");
    await setupOrg(cookieA, "OrgV1CA");
    keyA = await generateApiKey(cookieA);
    cookieB = await signup("v1contacts-B");
    await setupOrg(cookieB, "OrgV1CB");
    keyB = await generateApiKey(cookieB);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("push {name,email} -> 201 created=true, email normalisé, l'id crée un deal (201)", async () => {
    const { status, json } = await push(keyA, { name: "Lead Un", email: "Lead.Un@Example.com " });
    expect(status).toBe(201);
    expect(json.success).toBe(true);
    expect(json.data.created).toBe(true);
    expect(json.data.id).toBeTruthy();
    expect(json.data.email).toBe("lead.un@example.com");

    const dealRes = await fetch(`${app.baseUrl}/api/v1/deals`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${keyA}` },
      body: JSON.stringify({ title: "Deal du lead", contactId: json.data.id, status: "LEAD" }),
    });
    expect(dealRes.status).toBe(201);
  });

  it("re-push du même email en autre casse -> 200, même id, created=false", async () => {
    const first = await push(keyA, { name: "Lead Deux", email: "lead.deux@example.com" });
    expect(first.status).toBe(201);
    const again = await push(keyA, { name: "Autre Nom", email: "LEAD.DEUX@EXAMPLE.COM" });
    expect(again.status).toBe(200);
    expect(again.json.data.id).toBe(first.json.data.id);
    expect(again.json.data.created).toBe(false);
  });

  // Les cas SIREN s'enchaînent : chacun réutilise la ClientOrg de ACME (siren 552100554).
  let acmeClientOrgId: string;
  let acmeContactId: string;

  it("SIREN neuf -> 201, ClientOrg créée (nom, siren, city)", async () => {
    const { status, json } = await push(keyA, {
      name: "Lead E1",
      email: em("e1"),
      siren: ISSUABLE_SIREN,
      organizationName: "ACME SAS",
      city: "Lyon",
    });
    expect(status).toBe(201);
    expect(json.data.clientOrgId).toBeTruthy();
    acmeClientOrgId = json.data.clientOrgId as string;
    acmeContactId = json.data.id;
    const co = await getJson<ClientOrgView>(cookieA, `/api/client-orgs/${acmeClientOrgId}`);
    expect(co.name).toBe("ACME SAS");
    expect(co.siren).toBe(ISSUABLE_SIREN);
    expect(co.city).toBe("Lyon");
  });

  it("SIRET sur un SIREN existant -> même ClientOrg, une seule ligne", async () => {
    const { status, json } = await push(keyA, { name: "Lead E2", email: em("e2"), siren: ISSUABLE_SIRET });
    expect(status).toBe(201);
    expect(json.data.clientOrgId).toBe(acmeClientOrgId);
    const same = (await clientOrgsOf(cookieA)).filter((c) => c.siren?.startsWith(ISSUABLE_SIREN));
    expect(same).toHaveLength(1);
  });

  it("sans organizationName -> nom de repli « SIREN <9 chiffres> »", async () => {
    const { status, json } = await push(keyA, { name: "Lead E3", email: em("e3"), siren: "732829320" });
    expect(status).toBe(201);
    const co = await getJson<ClientOrgView>(cookieA, `/api/client-orgs/${json.data.clientOrgId}`);
    expect(co.name).toBe("SIREN 732829320");
  });

  it("ClientOrg existante jamais modifiée", async () => {
    const { status, json } = await push(keyA, {
      name: "Lead E4",
      email: em("e4"),
      siren: ISSUABLE_SIREN,
      organizationName: "Autre Nom",
      city: "Paris",
    });
    expect(status).toBe(201);
    expect(json.data.clientOrgId).toBe(acmeClientOrgId);
    const co = await getJson<ClientOrgView>(cookieA, `/api/client-orgs/${acmeClientOrgId}`);
    expect(co.name).toBe("ACME SAS");
    expect(co.city).toBe("Lyon");
  });

  it("contact existant complété (clientOrgId, organizationName NULL), jamais écrasé", async () => {
    const first = await push(keyA, { name: "Nom A", email: em("e5") });
    expect(first.status).toBe(201);
    expect(first.json.data.clientOrgId).toBeNull();
    const second = await push(keyA, {
      name: "Nom B",
      email: em("e5"),
      siren: "443061841",
      organizationName: "Org E5",
    });
    expect(second.status).toBe(200);
    expect(second.json.data.id).toBe(first.json.data.id);
    expect(second.json.data.clientOrgId).toBeTruthy();
    expect(second.json.data.name).toBe("Nom A");
    expect(second.json.data.organizationName).toBe("Org E5");

    const third = await push(keyA, { name: "Nom C", email: em("e5"), siren: ISSUABLE_SIREN, organizationName: "Org X" });
    expect(third.status).toBe(200);
    expect(third.json.data.clientOrgId).toBe(second.json.data.clientOrgId);
    expect(third.json.data.organizationName).toBe("Org E5");
  });

  it("jokers ILIKE (_ et %) dans l'email -> jamais de rapprochement avec un autre contact", async () => {
    const target = await push(keyA, { name: "Cible", email: `axb.${sfx}@wild.test` });
    expect(target.status).toBe(201);
    const underscore = await push(keyA, { name: "Souligné", email: `a_b.${sfx}@wild.test` });
    expect(underscore.status).toBe(201);
    expect(underscore.json.data.id).not.toBe(target.json.data.id);
    const percent = await push(keyA, { name: "Pourcent", email: `%.${sfx}@wild.test` });
    expect(percent.status).toBe(201);
    expect(percent.json.data.id).not.toBe(target.json.data.id);
    expect(percent.json.data.name).toBe("Pourcent");
  });

  it("contact déjà rattaché + nouveau SIREN -> aucune ClientOrg créée", async () => {
    const first = await push(keyA, { name: "Rattaché", email: em("e7"), siren: ISSUABLE_SIREN });
    expect(first.status).toBe(201);
    const again = await push(keyA, { name: "Rattaché", email: em("e7"), siren: "356000000", organizationName: "Inutile" });
    expect(again.status).toBe(200);
    expect(again.json.data.clientOrgId).toBe(first.json.data.clientOrgId);
    const orphan = (await clientOrgsOf(cookieA)).filter((c) => c.siren?.startsWith("356000000"));
    expect(orphan).toHaveLength(0);
  });

  it("ligne legacy (casse mixte, créée via POST /api/contacts) retrouvée -> 200", async () => {
    const res = await fetch(`${app.baseUrl}/api/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieA },
      body: JSON.stringify({ name: "Legacy", email: `Legacy.Mixed-${sfx}@Case.test` }),
    });
    expect(res.status).toBe(201);
    const legacy = (await res.json()) as { id: string };
    const { status, json } = await push(keyA, { name: "Legacy", email: `legacy.mixed-${sfx}@case.test` });
    expect(status).toBe(200);
    expect(json.data.id).toBe(legacy.id);
    expect(json.data.created).toBe(false);
  });

  it("5 pushs concurrents identiques -> un 201, quatre 200, un Contact, une ClientOrg", async () => {
    const body = { name: "Lead E6", email: em("e6"), siren: "542051180", organizationName: "Concurrence SA" };
    const results = await Promise.all(Array.from({ length: 5 }, () => push(keyA, body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(4);
    expect(new Set(results.map((r) => r.json.data.id)).size).toBe(1);
    expect((await contactsOf(cookieA)).filter((c) => c.email === em("e6"))).toHaveLength(1);
    expect((await clientOrgsOf(cookieA)).filter((c) => c.siren === "542051180")).toHaveLength(1);
  });

  it("concurrence sur deux emails différents du même SIREN -> une seule ClientOrg", async () => {
    const siren = "775665912";
    const results = await Promise.all(
      [1, 2, 3, 4].map((i) => push(keyA, { name: `Multi ${i}`, email: em(`m${i}`), siren })),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.json.data.clientOrgId)).size).toBe(1);
    expect((await clientOrgsOf(cookieA)).filter((c) => c.siren === siren)).toHaveLength(1);
  });

  it("isolation : org B crée ses propres lignes ; orgId/clientOrgId du body ignorés", async () => {
    const b = await push(keyB, { name: "Lead E1 B", email: em("e1"), siren: ISSUABLE_SIREN, organizationName: "ACME B" });
    expect(b.status).toBe(201);
    expect(b.json.data.created).toBe(true);
    expect(b.json.data.id).not.toBe(acmeContactId);
    expect(b.json.data.clientOrgId).not.toBe(acmeClientOrgId);

    const coA = await getJson<ClientOrgView>(cookieA, `/api/client-orgs/${acmeClientOrgId}`);
    expect(coA.name).toBe("ACME SAS");
    expect((await contactsOf(cookieB)).some((c) => c.id === acmeContactId)).toBe(false);

    const over = await push(keyA, {
      name: "Overposting",
      email: em("over"),
      clientOrgId: b.json.data.clientOrgId,
      orgId: "org-b-inconnue",
    });
    expect(over.status).toBe(201);
    expect(over.json.data.clientOrgId).toBeNull();
    expect((await contactsOf(cookieA)).some((c) => c.id === over.json.data.id)).toBe(true);
    expect((await contactsOf(cookieB)).some((c) => c.id === over.json.data.id)).toBe(false);
  });

  it("sans clé ou avec clé invalide -> 401 enveloppe unauthorized", async () => {
    const noKey = await fetch(`${app.baseUrl}/api/v1/contacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "X", email: em("nokey") }),
    });
    expect(noKey.status).toBe(401);
    const noKeyBody = (await noKey.json()) as PushBody;
    expect(noKeyBody.success).toBe(false);
    expect(noKeyBody.error?.code).toBe("unauthorized");

    const bad = await push("ksl_live_invalide", { name: "X", email: em("badkey") });
    expect(bad.status).toBe(401);
    expect(bad.json.success).toBe(false);
    expect(bad.json.error?.code).toBe("unauthorized");
  });

  it.each([
    ["email absent", { name: "X" }],
    ["email invalide", { name: "X", email: "pas-un-email" }],
    ["name vide", { name: "", email: "vide@push.test" }],
    ["siren Luhn faux", { name: "X", email: "luhn@push.test", siren: "123456789" }],
    ["siren 8 chiffres", { name: "X", email: "huit@push.test", siren: "55210055" }],
  ])("payload invalide (%s) -> 400 bad_request", async (_label, body) => {
    const { status, json } = await push(keyA, body);
    expect(status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error?.code).toBe("bad_request");
  });
});
