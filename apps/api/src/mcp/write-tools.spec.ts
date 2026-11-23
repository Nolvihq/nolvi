import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { addMember, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool, mcpRpc } from "../test-helpers/mcp-client";
import { obtainToken } from "../test-helpers/oauth-flow";

// e2e des outils d'écriture MCP du plan 15 (MCP-02, MCP-03) : brouillons seulement, gardes de l'UI reproduites,
// journal McpAudit. Un seul bootTestApp pour la spec (règle du harnais), sans AI_PROVIDER : l'IA de Kessel n'est
// pas nécessaire à create_proposal_draft (D-06). Postgres réel, aucun mock.

const READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";
const WRITE_TOOLS = [
  "create_proposal_draft",
  "generate_proposal_draft",
  "update_proposal_draft",
  "log_time",
  "create_invoice_draft",
  "update_invoice_draft",
] as const;

interface LineInput {
  pricingItemId?: string;
  description: string;
  quantity: number;
  unitPrice?: number;
  vatRate?: number;
}

describe("e2e outils d'écriture MCP : brouillon de proposition (MCP-02, plan 15)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let apiKey: { key: string; id: string };
  let readOnlyToken: string;
  let dealId: string;
  let gridItemId: string;
  let otherOrgId: string;
  let stranger: SignedUp;

  async function post<T>(who: SignedUp, path: string, body: unknown): Promise<T> {
    const res = await fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: who.cookie },
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(201);
    return (await res.json()) as T;
  }

  async function createDeal(who: SignedUp, title: string): Promise<string> {
    const contact = await post<{ id: string }>(who, "/api/contacts", {
      name: "Contact",
      email: `c+${Date.now()}-${Math.random().toString(36).slice(2)}@x.test`,
    });
    return (await post<{ id: string }>(who, "/api/deals", { title, contactId: contact.id, status: "LEAD" })).id;
  }

  const aiUnits = async (): Promise<number> =>
    (await app.basePrisma.usageCounter.findMany({ where: { orgId, kind: "AI" } })).reduce((sum, row) => sum + row.count, 0);

  beforeAll(async () => {
    app = await bootTestApp({ env: { AI_PROVIDER: undefined } });

    owner = await signup(app, "wt-owner");
    orgId = await createTestOrg(app, owner.cookie, "WtOrg");
    apiKey = await createMcpApiKey(app, orgId, owner.userId);
    dealId = await createDeal(owner, "Deal d'écriture");
    gridItemId = (
      await post<{ id: string }>(owner, "/api/pricing-items", { name: "Journée de conception", unitPrice: 650, unit: "jour" })
    ).id;
    readOnlyToken = (await obtainToken(app, owner.cookie, { readOnly: true })).token.access_token;

    stranger = await signup(app, "wt-stranger");
    otherOrgId = await createTestOrg(app, stranger.cookie, "WtOther");
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("create_proposal_draft (tracer)", () => {
    it("crée un brouillon chiffré sur la grille, signale les lignes hors grille, sans IA ni quota, avec audit", async () => {
      const lines: LineInput[] = [
        { pricingItemId: gridItemId, description: "Conception", quantity: 2, unitPrice: 1 },
        { description: "Hébergement", quantity: 1, unitPrice: 30 },
      ];
      const unitsBefore = await aiUnits();

      const result = await mcpCallTool(app, apiKey.key, "create_proposal_draft", {
        dealId,
        title: "Refonte du site",
        sections: [{ heading: "Périmètre", paragraphs: ["Refonte complète."], bullets: ["Maquettes", "Intégration"] }],
        lines,
        // Clés étrangères injectées par l'assistant : retirées, jamais appliquées.
        status: "SENT",
        orgId: otherOrgId,
      });

      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("Brouillon créé.");
      expect(result.text).toContain("1 ligne(s) hors de la grille tarifaire, marquée(s) « à vérifier » dans Kessel : Hébergement.");

      const proposals = await app.basePrisma.proposal.findMany({
        where: { title: "Refonte du site" },
        include: { lines: { orderBy: { position: "asc" } } },
      });
      expect(proposals).toHaveLength(1);
      const [proposal] = proposals;
      expect(proposal).toMatchObject({ orgId, dealId, status: "DRAFT" });
      expect(proposal.lines.map((line) => line.description)).toEqual(["Journée de conception", "Hébergement"]);
      expect(proposal.lines.map((line) => String(line.unitPrice))).toEqual(["650", "30"]);
      expect(proposal.lines.map((line) => line.needsReview)).toEqual([false, true]);
      expect(await aiUnits()).toBe(unitsBefore);

      const audits = await app.basePrisma.mcpAudit.findMany({ where: { orgId, tool: "create_proposal_draft" } });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        outcome: "OK",
        targetId: proposal.id,
        apiKeyId: apiKey.id,
        userId: owner.userId,
        connectionId: null,
      });
    });

    it("connexion OAuth en lecture seule : refus avec le message exact, rien de créé, audit REFUSED_SCOPE", async () => {
      const before = await app.basePrisma.proposal.count({ where: { orgId } });

      const result = await mcpCallTool(app, readOnlyToken, "create_proposal_draft", {
        dealId,
        title: "Ne doit pas exister",
        sections: [],
        lines: [{ description: "Prestation", quantity: 1, unitPrice: 10 }],
      });

      expect(result.isError).toBe(true);
      expect(result.text).toBe(READ_ONLY_MESSAGE);
      expect(await app.basePrisma.proposal.count({ where: { orgId } })).toBe(before);
      const connection = await app.basePrisma.mcpConnection.findFirstOrThrow({ where: { orgId, userId: owner.userId, readOnly: true } });
      const refusals = await app.basePrisma.mcpAudit.findMany({ where: { orgId, outcome: "REFUSED_SCOPE" } });
      expect(refusals).toHaveLength(1);
      expect(refusals[0]).toMatchObject({ tool: "create_proposal_draft", connectionId: connection.id, userId: owner.userId, targetId: null });
    });

    it("tools/list d'une connexion en lecture seule ne contient aucun outil d'écriture", async () => {
      const rpc = await mcpRpc(app, readOnlyToken, "tools/list");
      const names = ((rpc.result?.tools ?? []) as Array<{ name: string }>).map((tool) => tool.name);
      expect(names).toContain("list_proposals");
      for (const tool of WRITE_TOOLS) expect(names).not.toContain(tool);
    });

    it("tools/list d'une clé complète expose create_proposal_draft avec ses annotations", async () => {
      const rpc = await mcpRpc(app, apiKey.key, "tools/list");
      const tools = (rpc.result?.tools ?? []) as Array<{ name: string; annotations?: Record<string, unknown> }>;
      expect(tools.find((tool) => tool.name === "create_proposal_draft")?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      });
    });

    it("lecteur : refus REFUSED_ROLE, rien de créé", async () => {
      const viewer = await signup(app, "wt-viewer");
      await addMember(app, owner.cookie, orgId, viewer.userId, "viewer");
      const viewerKey = (await createMcpApiKey(app, orgId, viewer.userId)).key;
      const before = await app.basePrisma.proposal.count({ where: { orgId } });

      const result = await mcpCallTool(app, viewerKey, "create_proposal_draft", {
        dealId,
        title: "Lecteur",
        sections: [],
        lines: [{ description: "Prestation", quantity: 1, unitPrice: 10 }],
      });

      expect(result.isError).toBe(true);
      expect(result.text).toBe(READ_ONLY_MESSAGE);
      expect(await app.basePrisma.proposal.count({ where: { orgId } })).toBe(before);
      expect(await app.basePrisma.mcpAudit.count({ where: { orgId, outcome: "REFUSED_ROLE" } })).toBe(1);
    });
  });
  describe("generate_proposal_draft sans IA configurée (D-05)", () => {
    it("message exact proposant create_proposal_draft, rien de créé, quota intact", async () => {
      const before = await app.basePrisma.proposal.count({ where: { orgId } });
      const unitsBefore = await aiUnits();

      const result = await mcpCallTool(app, apiKey.key, "generate_proposal_draft", { dealId, brief: "Un brief." });

      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        "L'IA de Kessel n'est pas configurée sur cette instance. Vous pouvez enregistrer un brouillon que vous rédigez vous-même avec create_proposal_draft.",
      );
      expect(await app.basePrisma.proposal.count({ where: { orgId } })).toBe(before);
      expect(await aiUnits()).toBe(unitsBefore);
    });
  });

  describe("update_proposal_draft : brouillon seulement (D-10)", () => {
    const NOT_DRAFT =
      "Ce document n'est plus un brouillon : l'assistant ne peut pas le modifier. Modifiez-le dans Kessel.";

    async function seedDraft(title: string): Promise<string> {
      const created = await mcpCallTool(app, apiKey.key, "create_proposal_draft", {
        dealId,
        title,
        sections: [{ heading: "Départ", paragraphs: ["Texte de départ."] }],
        lines: [{ description: "Ligne de départ", quantity: 1, unitPrice: 10 }],
      });
      expect(created.isError, created.text).toBe(false);
      return (created.data as { proposalId: string }).proposalId;
    }

    const readProposal = (id: string) =>
      app.basePrisma.proposal.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });

    it("sur un brouillon : titre, corps et lignes remplacés, lignes hors grille re-marquées", async () => {
      const id = await seedDraft("Brouillon à modifier");

      const result = await mcpCallTool(app, apiKey.key, "update_proposal_draft", {
        proposalId: id,
        title: "Titre modifié",
        sections: [{ heading: "Nouveau", paragraphs: ["Nouveau texte."] }],
        lines: [
          { pricingItemId: gridItemId, quantity: 3, unitPrice: 5 },
          { description: "Support", quantity: 1, unitPrice: 100 },
        ],
      });

      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain("1 ligne(s) hors de la grille tarifaire, marquée(s) « à vérifier » dans Kessel : Support.");
      const row = await readProposal(id);
      expect(row.title).toBe("Titre modifié");
      expect(row.status).toBe("DRAFT");
      expect(JSON.stringify(row.bodyJson)).toContain("Nouveau texte.");
      expect(row.lines.map((line) => [line.description, String(line.unitPrice), line.needsReview])).toEqual([
        ["Journée de conception", "650", false],
        ["Support", "100", true],
      ]);
      const audit = await app.basePrisma.mcpAudit.findMany({ where: { orgId, tool: "update_proposal_draft", targetId: id } });
      expect(audit).toHaveLength(1);
      expect(audit[0].outcome).toBe("OK");
    });

    it("titre seul : les lignes et le corps restent en l'état", async () => {
      const id = await seedDraft("Titre seul");
      const before = await readProposal(id);

      const result = await mcpCallTool(app, apiKey.key, "update_proposal_draft", { proposalId: id, title: "Autre titre" });

      expect(result.isError, result.text).toBe(false);
      const after = await readProposal(id);
      expect(after.title).toBe("Autre titre");
      expect(after.bodyJson).toEqual(before.bodyJson);
      expect(after.lines.map((line) => line.id)).toEqual(before.lines.map((line) => line.id));
    });

    for (const status of ["SENT", "SIGNED"] as const) {
      it(`proposition ${status} : refus D-10, titre, corps et lignes inchangés`, async () => {
        const id = await seedDraft(`Déjà partie ${status}`);
        await app.basePrisma.proposal.update({ where: { id }, data: { status } });
        const before = await readProposal(id);

        const result = await mcpCallTool(app, apiKey.key, "update_proposal_draft", {
          proposalId: id,
          title: "Ne doit pas passer",
          sections: [{ heading: "X", paragraphs: ["Ne doit pas passer."] }],
          lines: [{ description: "Ne doit pas passer", quantity: 9, unitPrice: 9 }],
        });

        expect(result.isError).toBe(true);
        expect(result.text).toBe(NOT_DRAFT);
        const after = await readProposal(id);
        expect(after.title).toBe(before.title);
        expect(after.status).toBe(status);
        expect(after.bodyJson).toEqual(before.bodyJson);
        expect(after.lines.map((line) => [line.id, line.description])).toEqual(before.lines.map((line) => [line.id, line.description]));
      });
    }

    it("proposition d'une autre org ou identifiant mal formé : message d'introuvable", async () => {
      const strangerDeal = await createDeal(stranger, "Deal étranger");
      const foreign = await post<{ id: string }>(stranger, "/api/proposals", {
        dealId: strangerDeal,
        title: "Proposition étrangère",
        bodyJson: { type: "doc", content: [{ type: "paragraph" }] },
      });

      for (const proposalId of [foreign.id, "pas-un-uuid"]) {
        const result = await mcpCallTool(app, apiKey.key, "update_proposal_draft", { proposalId, title: "Intrusion" });
        expect(result.isError).toBe(true);
        expect(result.text).toBe("Élément introuvable.");
      }
      expect((await app.basePrisma.proposal.findUniqueOrThrow({ where: { id: foreign.id } })).title).toBe("Proposition étrangère");
    });

    it("ligne d'un article de grille inconnu : message d'introuvable, brouillon inchangé", async () => {
      const id = await seedDraft("Grille inconnue");
      const before = await readProposal(id);

      const result = await mcpCallTool(app, apiKey.key, "update_proposal_draft", {
        proposalId: id,
        lines: [{ pricingItemId: "00000000-0000-4000-8000-000000000000", quantity: 1 }],
      });

      expect(result.isError).toBe(true);
      expect(result.text).toBe("Élément introuvable.");
      expect((await readProposal(id)).lines.map((line) => line.id)).toEqual(before.lines.map((line) => line.id));
    });
  });
});
