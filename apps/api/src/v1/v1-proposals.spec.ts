import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e API-02 — /api/v1/proposals ne publie PAS needsReview (05 IN-05, D-07) : le marqueur « ligne IA à
// vérifier » est interne (web, outils MCP). Les autres champs d'une ligne restent publiés. Isolation
// cross-org : la clé de l'org A reçoit 404 sur une proposition de l'org B.
// Langue des erreurs (06 IN-03, D-23) : un appel par clé d'API répond dans la langue de l'organisation de la clé
// (defaultLocale) quand la requête ne demande aucune langue ; le 401 reste le texte fixe "Unauthorized".

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

type TestOrg = { orgId: string; apiKey: string };

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e /api/v1/proposals (needsReview non exposé — real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let orgA: TestOrg;
  let orgB: TestOrg;
  let proposalAId: string;
  let proposalBId: string;
  let dealAId: string;
  let dealBId: string;
  let orgEn: TestOrg;
  let orgRevoked: TestOrg;

  async function createOrg(label: string): Promise<TestOrg> {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const signupRes = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `v1prop-${label}+${unique}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: `v1prop-${label}`,
      }),
    });
    expect([200, 201]).toContain(signupRes.status);
    const cookie = cookieFrom(signupRes);

    const orgRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: `OrgV1Prop${label}`, slug: `orgv1prop-${label}-${unique}` }),
    });
    expect([200, 201]).toContain(orgRes.status);
    const orgId = ((await orgRes.json()) as { id: string }).id;
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: orgId }),
    });

    const keyRes = await fetch(`${app.baseUrl}/api/settings/api-keys`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "test-key" }),
    });
    expect(keyRes.status).toBe(201);
    return { orgId, apiKey: ((await keyRes.json()) as { key: string }).key };
  }

  // Proposition d'une org avec une ligne hors grille (needsReview vrai), comme le chemin IA la crée.
  async function seedProposal(org: TestOrg): Promise<{ proposalId: string; dealId: string }> {
    const contact = await app.forOrg(org.orgId).contact.create({
      data: { name: "Client", email: `c-${Date.now()}-${Math.random().toString(36).slice(2)}@v1prop.test` } as never,
    });
    const deal = await app.forOrg(org.orgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(org.orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Proposition IA",
        bodyJson: { type: "doc", content: [] },
        lines: {
          create: [{ description: "Ligne hors grille", quantity: 2, unitPrice: 100, position: 0, needsReview: true }],
        },
      } as never,
    });
    return { proposalId: (proposal as { id: string }).id, dealId: (deal as { id: string }).id };
  }

  beforeAll(async () => {
    app = await bootTestApp();
    orgA = await createOrg("a");
    orgB = await createOrg("b");
    const a = await seedProposal(orgA);
    proposalAId = a.proposalId;
    dealAId = a.dealId;
    const b = await seedProposal(orgB);
    proposalBId = b.proposalId;
    dealBId = b.dealId;
    orgEn = await createOrg("en");
    await app.basePrisma.organization.update({ where: { id: orgEn.orgId }, data: { defaultLocale: "en" } });
    orgRevoked = await createOrg("rev");
    await app.basePrisma.apiKey.updateMany({ where: { orgId: orgRevoked.orgId }, data: { revokedAt: new Date() } });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("GET /api/v1/proposals -> 200, aucune ligne n'a needsReview, les autres champs sont publiés", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/proposals?limit=100`, {
      headers: { Authorization: `Bearer ${orgA.apiKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string; lines: Array<Record<string, unknown>> }> };
    const item = body.data.find((p) => p.id === proposalAId);
    expect(item).toBeDefined();
    expect(item!.lines).toHaveLength(1);
    for (const p of body.data) for (const line of p.lines) expect(line).not.toHaveProperty("needsReview");
    expect(item!.lines[0]).toMatchObject({
      description: "Ligne hors grille",
      quantity: "2",
      unitPrice: "100",
      lineTotal: "200.00",
      position: 0,
    });
    expect(item!.lines[0]).toHaveProperty("id");
    expect(item!.lines[0]).toHaveProperty("vatRate");
  });

  it("GET /api/v1/proposals/:id -> 200, data.lines sans needsReview", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/proposals/${proposalAId}`, {
      headers: { Authorization: `Bearer ${orgA.apiKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { id: string; lines: Array<Record<string, unknown>> } };
    expect(body.data.id).toBe(proposalAId);
    expect(body.data.lines).toHaveLength(1);
    for (const line of body.data.lines) expect(line).not.toHaveProperty("needsReview");
    expect(body.data.lines[0]).toMatchObject({ description: "Ligne hors grille", position: 0 });
  });

  it("POST /api/v1/proposals -> 201, la proposition créée n'expose pas needsReview", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${orgA.apiKey}` },
      body: JSON.stringify({ dealId: dealAId, title: "Créée par partenaire", bodyJson: { type: "doc", content: [] } }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { title: string; lines: Array<Record<string, unknown>> } };
    expect(body.data.title).toBe("Créée par partenaire");
    expect(Array.isArray(body.data.lines)).toBe(true);
    for (const line of body.data.lines) expect(line).not.toHaveProperty("needsReview");
  });

  it("WR-02 : POST ignore lines[].needsReview du partenaire, aucune ligne n'est stockée", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${orgA.apiKey}` },
      body: JSON.stringify({
        dealId: dealAId,
        title: "Avec lignes forgées",
        bodyJson: { type: "doc", content: [] },
        lines: [{ description: "Forgée", quantity: 1, unitPrice: 10, position: 0, needsReview: true }],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { data: { id: string; lines: unknown[] } };
    expect(body.data.lines).toHaveLength(0);
    const flagged = await app.basePrisma.quoteLine.count({ where: { proposalId: body.data.id, needsReview: true } });
    expect(flagged).toBe(0);
    const stored = await app.basePrisma.quoteLine.count({ where: { proposalId: body.data.id } });
    expect(stored).toBe(0);
  });

  it("cross-org : la clé de l'org A reçoit 404 sur une proposition de l'org B", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/proposals/${proposalBId}`, {
      headers: { Authorization: `Bearer ${orgA.apiKey}` },
    });
    expect(res.status).toBe(404);
    const list = await fetch(`${app.baseUrl}/api/v1/proposals?limit=100`, {
      headers: { Authorization: `Bearer ${orgA.apiKey}` },
    });
    const body = (await list.json()) as { data: Array<{ id: string }> };
    expect(body.data.map((p) => p.id)).not.toContain(proposalBId);
  });

  // Un dealId d'une autre organisation : 404 avec une clé de catalogue (domain.proposals.deal_id_not_found).
  function postForeignDeal(apiKey: string, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(`${app.baseUrl}/api/v1/proposals`, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${apiKey}`, ...headers },
      body: JSON.stringify({ dealId: dealBId, title: "Autre org", bodyJson: { type: "doc", content: [] } }),
    });
  }

  async function errorOf(res: Response): Promise<{ code: string; message: string }> {
    return ((await res.json()) as { error: { code: string; message: string } }).error;
  }

  it("org en anglais, sans cookie ni Accept-Language : erreur v1 en anglais, code inchangé", async () => {
    const res = await postForeignDeal(orgEn.apiKey);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: "not_found", message: "dealId not found in the organisation." });
  });

  it("org en français : erreur v1 en français", async () => {
    const res = await postForeignDeal(orgA.apiKey);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: "not_found", message: "dealId introuvable dans l'organisation." });
  });

  it("une langue demandée par Accept-Language l'emporte sur celle de l'organisation", async () => {
    const res = await postForeignDeal(orgEn.apiKey, { "accept-language": "fr-FR,fr;q=0.9" });
    expect((await errorOf(res)).message).toBe("dealId introuvable dans l'organisation.");
  });

  it("une langue non prise en charge laisse décider l'organisation", async () => {
    const res = await postForeignDeal(orgEn.apiKey, { "accept-language": "de", cookie: "kessel_lang=de" });
    expect((await errorOf(res)).message).toBe("dealId not found in the organisation.");
  });

  it("clé absente ou révoquée : 401 \"Unauthorized\" dans les deux cas", async () => {
    const missing = await fetch(`${app.baseUrl}/api/v1/proposals`);
    expect(missing.status).toBe(401);
    expect(await errorOf(missing)).toEqual({ code: "unauthorized", message: "Unauthorized" });
    const revoked = await fetch(`${app.baseUrl}/api/v1/proposals`, {
      headers: { Authorization: `Bearer ${orgRevoked.apiKey}`, "accept-language": "en" },
    });
    expect(revoked.status).toBe(401);
    expect(await errorOf(revoked)).toEqual({ code: "unauthorized", message: "Unauthorized" });
  });
});
