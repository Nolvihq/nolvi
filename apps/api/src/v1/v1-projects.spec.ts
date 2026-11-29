import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";

// e2e API-02 — /api/v1/projects n'expose PAS hourlyRate (A3, T-07-11) : le taux est interne à l'agence.
// Les autres champs du projet restent publiés.

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const SEED_RATE = "150.00";

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

describe("e2e /api/v1/projects (A3 : hourlyRate non exposé — real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let apiKey: string;
  let projectId: string;

  beforeAll(async () => {
    app = await bootTestApp();

    const signupRes = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `v1proj+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: "v1proj",
      }),
    });
    expect([200, 201]).toContain(signupRes.status);
    const cookie = cookieFrom(signupRes);

    const orgRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "OrgV1Proj",
        slug: `orgv1proj-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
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
    apiKey = ((await keyRes.json()) as { key: string }).key;

    const contact = await app.forOrg(orgId).contact.create({
      data: { name: "Client", email: `c-${Date.now()}@v1proj.test` } as never,
    });
    const deal = await app.forOrg(orgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await app.forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Proposition",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await app.forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet partenaire",
        budgetSnapshot: { total: "5000.00" },
        hourlyRate: SEED_RATE,
      } as never,
    });
    projectId = (project as { id: string }).id;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("GET /api/v1/projects -> 200, aucun élément n'a hourlyRate", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/projects?limit=100`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<Record<string, unknown>> };
    const item = body.data.find((p) => p.id === projectId);
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("hourlyRate");
    expect(item).toMatchObject({ title: "Projet partenaire", status: "ACTIVE" });
    expect(item).toHaveProperty("budgetSnapshot");
    for (const p of body.data) expect(p).not.toHaveProperty("hourlyRate");
  });

  it("GET /api/v1/projects/:id -> 200, data sans hourlyRate, autres champs présents", async () => {
    const res = await fetch(`${app.baseUrl}/api/v1/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).not.toHaveProperty("hourlyRate");
    expect(body.data).toMatchObject({ id: projectId, title: "Projet partenaire", status: "ACTIVE" });
    expect(body.data).toHaveProperty("budgetSnapshot");
  });
});
