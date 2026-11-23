import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "@kessel/ai";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e AiGenerationService (D-16, D-12, D-05, D-06) : Postgres réel, seule I/O fakée : le générateur IA,
// dont le comportement est choisi par cas. Un seul boot ; chaque cas utilise une org fraîche (compteur nul).
// Les classes d'erreur de @kessel/ai sont chargées après le boot (le module lit DATABASE_URL au chargement).

const CREATE_ORG = "/api/auth/organization/create";
const NEUTRAL_503 = "Génération IA indisponible.";
const MALFORMED_MESSAGE = "Le modèle n'a pas rendu une proposition exploitable. Réessayez ou rédigez à la main.";
const BRIEF = "Brief confidentiel : refonte du site de Dupont SARL.";
const ENV_KEYS = ["QUOTA_AI_PER_MONTH"] as const;

const OUTPUT: GeneratedProposal = {
  scope: "Proposition de test",
  deliverables: ["Livrable"],
  effortNotes: "Notes",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Texte."], bullets: [] }],
  quoteLines: [{ description: "Prestation", quantity: 1, unitPrice: 100 }],
};

type Behavior = (onProviderResponse?: () => void) => Promise<GeneratedProposal>;

interface Tenant {
  user: SignedUp;
  orgId: string;
  dealId: string;
}

describe("e2e AiGenerationService : unité rendue sur sortie inexploitable, 502 et 503 neutres (D-16, D-12)", () => {
  const savedEnv = new Map<string, string | undefined>();
  let app: TestApp;
  let behavior: Behavior = async () => OUTPUT;
  let generatorCalls = 0;
  let ai: typeof import("@kessel/ai");

  const generator: ProposalGenerator = {
    async generate(_input: GenerateProposalInput, onProviderResponse?: () => void): Promise<GeneratedProposal> {
      generatorCalls += 1;
      return behavior(onProviderResponse);
    },
  };

  const post = (cookie: string, path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  async function freshTenant(label: string): Promise<Tenant> {
    const user = await signup(app, label);
    const orgRes = await post(user.cookie, CREATE_ORG, {
      name: label,
      slug: `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(orgRes.status);
    const org = (await orgRes.json()) as { id: string };
    await setActive(app, user.cookie, org.id);
    const contact = (await (await post(user.cookie, "/api/contacts", { name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` })).json()) as { id: string };
    const deal = (await (await post(user.cookie, "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    return { user, orgId: org.id, dealId: deal.id };
  }

  const generate = (t: Tenant, dealId: string = t.dealId) =>
    post(t.user.cookie, "/api/proposals/generate", { dealId, brief: BRIEF });

  async function unitsUsed(t: Tenant): Promise<number> {
    const rows = await app.basePrisma.usageCounter.findMany({ where: { orgId: t.orgId, kind: "AI" } });
    return rows.reduce((sum, row) => sum + row.count, 0);
  }

  const proposalCount = (t: Tenant) => app.basePrisma.proposal.count({ where: { orgId: t.orgId } });

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv.set(key, process.env[key]);
    app = await bootTestApp({
      proposalGenerator: generator,
      env: { AI_PROVIDER: "anthropic", KESSEL_AI_MODEL: "claude-test", ANTHROPIC_API_KEY: "sk-ant-api03-test" },
    });
    ai = await import("@kessel/ai");
  });

  afterAll(async () => {
    await app?.stop();
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("(a) sortie mal formée après le réessai : 502 MODEL_OUTPUT_MALFORMED, aucune proposition, quota intact", async () => {
    const t = await freshTenant("gen-malformed");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      onProviderResponse?.();
      throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
    };
    const proposalsBefore = await proposalCount(t);
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(502);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("MODEL_OUTPUT_MALFORMED");
    expect(body.message).toBe(MALFORMED_MESSAGE);
    expect(await proposalCount(t)).toBe(proposalsBefore);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(b) erreur de transport sans réponse : 503 neutre, quota intact", async () => {
    const t = await freshTenant("gen-transport");
    behavior = async () => {
      throw new ai.AiProviderError(429);
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(503);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("AI_PROVIDER_UNAVAILABLE");
    expect(body.message).toBe(NEUTRAL_503);
    expect(JSON.stringify(body)).not.toMatch(/anthropic|API_KEY|429|AI_PROVIDER\b/i);
    expect(await unitsUsed(t)).toBe(unitsBefore);
  });

  it("(c) sortie valide : proposition créée, une unité consommée", async () => {
    const t = await freshTenant("gen-ok");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t);

    expect(res.status).toBe(201);
    expect(await unitsUsed(t)).toBe(unitsBefore + 1);
    expect(await proposalCount(t)).toBe(1);
  });

  it("(d) le fournisseur répond puis la persistance échoue (deal d'une autre org) : erreur existante, unité gardée", async () => {
    const t = await freshTenant("gen-persist");
    const other = await freshTenant("gen-persist-other");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    const unitsBefore = await unitsUsed(t);

    const res = await generate(t, other.dealId);

    expect(res.status).toBe(404);
    expect(await unitsUsed(t)).toBe(unitsBefore + 1);
    expect(await proposalCount(t)).toBe(0);
  });
});
