import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "@kessel/ai";
import { bootTestApp } from "../test-app";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e réglage IA par org (ONB-07, D-25 à D-27) — Postgres réel. Seule I/O fakée : le générateur IA,
// un espion qui compte ses appels : désactiver l'IA doit empêcher tout appel (le brief n'est jamais
// transmis au fournisseur, T-04-29).

const CREATE_ORG = "/api/auth/organization/create";
const DOC_OUTPUT: GeneratedProposal = {
  scope: "Proposition espion",
  deliverables: ["Livrable"],
  effortNotes: "Notes",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte."], bullets: [] }],
  quoteLines: [{ description: "Prestation", quantity: 1, unitPrice: 100 }],
};

class SpyGenerator implements ProposalGenerator {
  calls = 0;
  async generate(_input: GenerateProposalInput): Promise<GeneratedProposal> {
    this.calls += 1;
    return DOC_OUTPUT;
  }
}

interface OrgAiBody {
  enabled: boolean;
  configured: boolean;
  provider: string | null;
  model: string | null;
  region: string | null;
  modelStatus: "tested" | "untested" | null;
}

describe("e2e /api/orgs/me/ai (ONB-07 : désactivation, lecture membres, isolation — real PG, générateur espion)", () => {
  const spy = new SpyGenerator();
  let app: TestApp;
  let owner: SignedUp;
  let ownerOrgId: string;
  let member: SignedUp;
  let other: SignedUp;

  async function createOrg(user: SignedUp, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const org = (await res.json()) as { id: string };
    await setActive(app, user.cookie, org.id);
    return org.id;
  }

  async function createDeal(cookie: string): Promise<string> {
    const post = (path: string, body: unknown) =>
      fetch(`${app.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify(body),
      });
    const contact = (await (await post("/api/contacts", { name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` })).json()) as { id: string };
    const deal = (await (await post("/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    return deal.id;
  }

  const generate = (cookie: string, dealId: string) =>
    fetch(`${app.baseUrl}/api/proposals/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ dealId, brief: "Brief confidentiel du client." }),
    });

  const getAi = (cookie: string) => fetch(`${app.baseUrl}/api/orgs/me/ai`, { headers: { cookie } });
  const patchAi = (cookie: string, body: unknown) =>
    fetch(`${app.baseUrl}/api/orgs/me/ai`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await bootTestApp({
      proposalGenerator: spy,
      env: {
        AI_PROVIDER: "anthropic",
        KESSEL_AI_MODEL: "claude-test",
        ANTHROPIC_API_KEY: "sk-ant-api03-test",
        PROCESSOR_AI_COUNTRY: "États-Unis",
      },
    });

    owner = await signup(app, "ai-owner");
    ownerOrgId = await createOrg(owner, "OrgAiOwner");
    member = await signup(app, "ai-member");
    await addMember(app, owner.cookie, ownerOrgId, member.userId, "member");
    await setActive(app, member.cookie, ownerOrgId);
    other = await signup(app, "ai-other");
    await createOrg(other, "OrgAiOther");
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("(a) GET : IA activée, configurée, fournisseur et modèle déclarés, modèle non testé, région déclarée", async () => {
    const res = await getAi(owner.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as OrgAiBody;
    expect(body).toMatchObject({
      enabled: true,
      configured: true,
      provider: "anthropic",
      model: "claude-test",
      region: "États-Unis",
      modelStatus: "untested",
    });
  });

  it("(b) PATCH enabled:false puis POST /generate : 403 AI_DISABLED_FOR_ORG sans aucun appel au générateur", async () => {
    const dealId = await createDeal(owner.cookie);

    const before = await generate(owner.cookie, dealId);
    expect(before.status).toBe(201);
    expect(spy.calls).toBe(1);

    const patch = await patchAi(owner.cookie, { enabled: false });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as OrgAiBody).enabled).toBe(false);

    const refused = await generate(owner.cookie, dealId);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { code: string }).code).toBe("AI_DISABLED_FOR_ORG");
    expect(spy.calls).toBe(1);

    const reread = (await (await getAi(owner.cookie)).json()) as OrgAiBody;
    expect(reread.enabled).toBe(false);
  });

  it("(c) membre : GET 200, PATCH 403", async () => {
    expect((await getAi(member.cookie)).status).toBe(200);
    expect((await patchAi(member.cookie, { enabled: true })).status).toBe(403);
    const reread = (await (await getAi(owner.cookie)).json()) as OrgAiBody;
    expect(reread.enabled).toBe(false);
  });

  it("(d) PATCH avec une valeur non booléenne : 400", async () => {
    expect((await patchAi(owner.cookie, { enabled: "non" })).status).toBe(400);
    expect((await patchAi(owner.cookie, {})).status).toBe(400);
  });

  it("(e) l'IA d'une autre org reste activée et utilisable", async () => {
    const otherSettings = (await (await getAi(other.cookie)).json()) as OrgAiBody;
    expect(otherSettings.enabled).toBe(true);
    const callsBefore = spy.calls;
    const res = await generate(other.cookie, await createDeal(other.cookie));
    expect(res.status).toBe(201);
    expect(spy.calls).toBe(callsBefore + 1);
  });

  it("(f) sans AI_PROVIDER : non configurée, fournisseur, modèle et statut valent null", async () => {
    const saved = process.env.AI_PROVIDER;
    process.env.AI_PROVIDER = "";
    try {
      const body = (await (await getAi(owner.cookie)).json()) as OrgAiBody;
      expect(body).toMatchObject({ enabled: false, configured: false, provider: null, model: null, modelStatus: null });
    } finally {
      if (saved === undefined) delete process.env.AI_PROVIDER;
      else process.env.AI_PROVIDER = saved;
    }
  });
});
