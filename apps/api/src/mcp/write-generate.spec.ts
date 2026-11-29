import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import type { GenerateProposalInput, GeneratedProposal, ProposalGenerator } from "@kessel/ai";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool } from "../test-helpers/mcp-client";

// e2e de generate_proposal_draft (plan 15, D-05, D-06, D-16) : même AiGenerationService que l'interface, canal mcp.
// Postgres réel ; seule I/O fakée : le générateur IA, dont le comportement est choisi par cas. Un seul boot.
// Les classes d'erreur de @kessel/ai sont chargées après le boot (le module lit DATABASE_URL au chargement).

const ENV_KEYS = ["QUOTA_AI_PER_MONTH", "AI_PROVIDER"] as const;
const BRIEF = "Brief confidentiel : refonte du site de Dupont SARL.";
const FALLBACK = "Vous pouvez enregistrer un brouillon que vous rédigez vous-même avec create_proposal_draft.";
const MALFORMED_MESSAGE = "Le modèle n'a pas rendu une proposition exploitable. Réessayez ou rédigez à la main.";
const UNEXPECTED_MESSAGE = "Une erreur est survenue dans Kessel. Réessayez dans un instant.";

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
  key: { key: string; id: string };
}

describe("e2e generate_proposal_draft (MCP-02, plan 15)", () => {
  const savedEnv = new Map<string, string | undefined>();
  let app: TestApp;
  let ai: typeof import("@kessel/ai");
  let behavior: Behavior = async (onProviderResponse) => {
    onProviderResponse?.();
    return OUTPUT;
  };
  let generatorCalls = 0;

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
    const orgId = await createTestOrg(app, user.cookie, label);
    await setActive(app, user.cookie, orgId);
    const contact = (await (
      await post(user.cookie, "/api/contacts", { name: "Client", email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test` })
    ).json()) as { id: string };
    const deal = (await (await post(user.cookie, "/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    return { user, orgId, dealId: deal.id, key: await createMcpApiKey(app, orgId, user.userId) };
  }

  const generate = (t: Tenant, dealId: string = t.dealId) =>
    mcpCallTool(app, t.key.key, "generate_proposal_draft", { dealId, brief: BRIEF });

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

  it("IA configurée : brouillon créé, compteur +1, audit sans le brief", async () => {
    const t = await freshTenant("mg-ok");
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    delete process.env.QUOTA_AI_PER_MONTH;
    const spies = (["log", "warn", "error", "debug"] as const).map((level) => vi.spyOn(Logger.prototype, level));

    const result = await generate(t);

    try {
      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("Brouillon créé.");
      expect(await proposalCount(t)).toBe(1);
      expect(await unitsUsed(t)).toBe(1);
      const proposal = await app.basePrisma.proposal.findFirstOrThrow({ where: { orgId: t.orgId } });
      expect(proposal.status).toBe("DRAFT");

      const audits = await app.basePrisma.mcpAudit.findMany({ where: { orgId: t.orgId } });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ tool: "generate_proposal_draft", outcome: "OK", targetId: proposal.id });
      expect(JSON.stringify(audits)).not.toContain("Dupont");
      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).not.toContain("Dupont");
      expect(logged).toContain("mcp.tool.call");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("IA de l'org coupée : message exact, générateur jamais appelé, rien de créé", async () => {
    const t = await freshTenant("mg-disabled");
    const patch = await fetch(`${app.baseUrl}/api/orgs/me/ai`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: t.user.cookie },
      body: JSON.stringify({ enabled: false }),
    });
    expect(patch.status).toBe(200);
    const callsBefore = generatorCalls;

    const result = await generate(t);

    expect(result.isError).toBe(true);
    expect(result.text).toBe(`L'IA de Kessel est désactivée pour cette organisation. ${FALLBACK}`);
    expect(generatorCalls).toBe(callsBefore);
    expect(await proposalCount(t)).toBe(0);
    expect(await unitsUsed(t)).toBe(0);
  });

  it("quota atteint : message avec n/max et date de remise à zéro, rien de créé", async () => {
    const t = await freshTenant("mg-quota");
    process.env.QUOTA_AI_PER_MONTH = "1";
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };
    expect((await generate(t)).isError).toBe(false);

    const refused = await generate(t);

    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(
      /^Le quota de générations IA du mois est atteint \(1\/1\), remis à zéro le 1er [a-zéû]+ \d{4}\. Vous pouvez enregistrer un brouillon que vous rédigez vous-même avec create_proposal_draft\.$/,
    );
    expect(await proposalCount(t)).toBe(1);
    expect(await unitsUsed(t)).toBe(1);
  });

  it("sortie mal formée deux fois : message D-16, aucune proposition, compteur inchangé", async () => {
    const t = await freshTenant("mg-malformed");
    delete process.env.QUOTA_AI_PER_MONTH;
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      onProviderResponse?.();
      throw new ai.MalformedModelOutputError([{ path: "", code: "invalid_json" }]);
    };

    const result = await generate(t);

    expect(result.isError).toBe(true);
    expect(result.text).toBe(MALFORMED_MESSAGE);
    expect(await proposalCount(t)).toBe(0);
    expect(await unitsUsed(t)).toBe(0);
  });

  it("fournisseur indisponible : message générique, ni fournisseur ni variable, quota rendu", async () => {
    const t = await freshTenant("mg-provider");
    delete process.env.QUOTA_AI_PER_MONTH;
    behavior = async () => {
      throw new ai.AiProviderError(429);
    };

    const result = await generate(t);

    expect(result.isError).toBe(true);
    expect(result.text).toBe(UNEXPECTED_MESSAGE);
    expect(await unitsUsed(t)).toBe(0);
  });

  it("deal d'une autre org : introuvable avant tout appel au fournisseur, quota intact", async () => {
    const t = await freshTenant("mg-own");
    const other = await freshTenant("mg-foreign");
    delete process.env.QUOTA_AI_PER_MONTH;
    const callsBefore = generatorCalls;

    const result = await generate(t, other.dealId);

    expect(result.isError).toBe(true);
    expect(result.text).toBe("Élément introuvable.");
    expect(generatorCalls).toBe(callsBefore);
    expect(await unitsUsed(t)).toBe(0);
  });

  it("10 générations parallèles avec un quota de 5 : exactement 5 brouillons, compteur à 5", async () => {
    const t = await freshTenant("mg-concurrent");
    process.env.QUOTA_AI_PER_MONTH = "5";
    behavior = async (onProviderResponse) => {
      onProviderResponse?.();
      return OUTPUT;
    };

    const results = await Promise.all(Array.from({ length: 10 }, () => generate(t)));

    expect(results.filter((result) => !result.isError)).toHaveLength(5);
    const refused = results.filter((result) => result.isError);
    expect(refused).toHaveLength(5);
    for (const result of refused) expect(result.text).toContain("(5/5)");
    expect(await proposalCount(t)).toBe(5);
    expect(await unitsUsed(t)).toBe(5);
  });
});
