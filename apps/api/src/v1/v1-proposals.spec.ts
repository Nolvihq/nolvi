import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e API-02 — /api/v1/proposals ne publie PAS needsReview (05 IN-05, D-07) : le marqueur « ligne IA à
// vérifier » est interne (web, outils MCP). Les autres champs d'une ligne restent publiés. Isolation
// cross-org : la clé de l'org A reçoit 404 sur une proposition de l'org B.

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
    proposalBId = (await seedProposal(orgB)).proposalId;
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
});
