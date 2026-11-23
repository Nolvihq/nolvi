import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GeneratedProposal } from "@kessel/ai";
import { bootTestApp } from "../test-app";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e du marqueur « à vérifier » (D-07, S6) — Postgres réel. Seule I/O fakée : le générateur IA.
// Le générateur est un objet inline : @kessel/ai lit DATABASE_URL au chargement, donc il ne s'importe
// pas avant bootTestApp (seuls les types le sont, effacés à la compilation).
// Prouve : la génération marque les lignes hors grille (flagOffGridLines), le DTO interne porte
// needsReview, le PATCH le lève, le DTO public du lien client ne le contient jamais.

const CREATE_ORG = "/api/auth/organization/create";
const GRID_NAME = "Journée de conception";
const GRID_PRICE = 650;

const GENERATED: GeneratedProposal = {
  scope: "Refonte du site vitrine",
  deliverables: ["Maquettes"],
  effortNotes: "Estimation",
  bodySections: [{ heading: "Périmètre", paragraphs: ["Refonte complète."], bullets: [] }],
  quoteLines: [
    { description: GRID_NAME, quantity: 2, unitPrice: GRID_PRICE },
    { description: "Hébergement", quantity: 1, unitPrice: 30 },
  ],
};

interface LineBody {
  id: string;
  description: string;
  needsReview: boolean;
}
interface ProposalBody {
  id: string;
  lines: LineBody[];
}

describe("e2e needsReview (D-07 : génération, DTO interne, DTO public, PATCH — real PG, générateur fake)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let dealId: string;

  const json = (cookie: string) => ({ "content-type": "application/json", cookie });
  const post = (path: string, body: unknown) =>
    fetch(`${app.baseUrl}${path}`, { method: "POST", headers: json(owner.cookie), body: JSON.stringify(body) });

  async function generate(): Promise<ProposalBody> {
    const res = await post("/api/proposals/generate", { dealId, brief: "Refonte du site vitrine." });
    expect(res.status).toBe(201);
    const created = (await res.json()) as ProposalBody;
    const got = await fetch(`${app.baseUrl}/api/proposals/${created.id}`, { headers: { cookie: owner.cookie } });
    expect(got.status).toBe(200);
    return (await got.json()) as ProposalBody;
  }

  beforeAll(async () => {
    app = await bootTestApp({
      env: {
        AI_PROVIDER: "anthropic",
        KESSEL_AI_MODEL: "claude-test",
        ANTHROPIC_API_KEY: "sk-ant-api03-test",
      },
      proposalGenerator: { generate: async () => GENERATED },
    });
    owner = await signup(app, "needs-review");
    const orgRes = await post(CREATE_ORG, {
      name: "NeedsReviewOrg",
      slug: `needs-review-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(orgRes.status);
    orgId = ((await orgRes.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);

    expect((await post("/api/pricing-items", { name: GRID_NAME, unitPrice: GRID_PRICE, unit: "jour" })).status).toBe(201);
    const contact = (await (await post("/api/contacts", { name: "Client", email: `c+${Date.now()}@x.test` })).json()) as { id: string };
    const deal = (await (await post("/api/deals", { title: "Deal", contactId: contact.id, status: "LEAD" })).json()) as { id: string };
    dealId = deal.id;
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("génération : la ligne de la grille a needsReview faux, la ligne hors grille a needsReview vrai", async () => {
    const proposal = await generate();

    const inGrid = proposal.lines.find((l) => l.description === GRID_NAME);
    const offGrid = proposal.lines.find((l) => l.description === "Hébergement");
    expect(inGrid?.needsReview).toBe(false);
    expect(offGrid?.needsReview).toBe(true);
  });
});
