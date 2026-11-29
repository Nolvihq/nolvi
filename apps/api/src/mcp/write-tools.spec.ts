import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_DEPOSIT_REFS } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { connectMcpClient, createMcpApiKey, createTestOrg, mcpCallTool, mcpRpc } from "../test-helpers/mcp-client";
import { obtainToken } from "../test-helpers/oauth-flow";

// e2e des outils d'écriture MCP du plan 15 (MCP-02, MCP-03) : brouillons seulement, gardes de l'UI reproduites,
// journal McpAudit. Un seul bootTestApp pour la spec (règle du harnais), sans AI_PROVIDER : l'IA de Kessel n'est
// pas nécessaire à create_proposal_draft (D-06). Postgres réel, aucun mock.

const READ_ONLY_MESSAGE =
  "Cette connexion est en lecture seule. Reconnectez l'assistant sans cocher « Lecture seule » pour créer des brouillons.";
const UNKNOWN_DEPOSIT_ID = "00000000-0000-4000-8000-000000000000";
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
  let projectId: string;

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
    projectId = await seedProject(app, owner.cookie);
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

    it("quantité ou prix au-delà de Decimal(12,2) : refus propre, rien de créé (WR-04)", async () => {
      const before = await app.basePrisma.proposal.count({ where: { orgId } });

      for (const line of [
        { description: "Énorme", quantity: 1e12, unitPrice: 1 },
        { description: "Énorme", quantity: 1, unitPrice: 1e12 },
      ]) {
        const result = await mcpCallTool(app, apiKey.key, "create_proposal_draft", {
          dealId,
          title: "Montant hors plage",
          sections: [],
          lines: [line],
        });
        expect(result.isError, result.text).toBe(true);
        expect(result.text).not.toContain("Une erreur est survenue");
      }
      expect(await app.basePrisma.proposal.count({ where: { orgId } })).toBe(before);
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

  describe("log_time (D-08, Pitfall 6)", () => {
    const SAVED = "Saisie enregistrée. Elle doit être approuvée par le propriétaire avant d'être facturable.";
    const REFUSED = "Saisie refusée : le projet n'est plus actif ou la période est verrouillée.";
    const entriesOf = (userId: string) => app.basePrisma.timeEntry.findMany({ where: { orgId, userId } });

    it("90 minutes sur un projet actif : entrée de l'utilisateur, message exact, audit", async () => {
      const result = await mcpCallTool(app, apiKey.key, "log_time", {
        projectId,
        date: "2026-03-02",
        durationMinutes: 90,
        description: "Atelier de cadrage",
      });

      expect(result.isError, result.text).toBe(false);
      expect(result.text).toContain(SAVED);
      const entry = await app.basePrisma.timeEntry.findFirstOrThrow({ where: { orgId, description: "Atelier de cadrage" } });
      expect(entry).toMatchObject({ userId: owner.userId, projectId, durationMinutes: 90, status: "DRAFT" });
      const audit = await app.basePrisma.mcpAudit.findMany({ where: { orgId, tool: "log_time", targetId: entry.id } });
      expect(audit).toHaveLength(1);
      expect(audit[0].outcome).toBe("OK");
    });

    it("duration ou hours à la place de durationMinutes : refus, aucune ligne", async () => {
      const before = (await entriesOf(owner.userId)).length;
      for (const wrong of [{ duration: 90 }, { hours: 1.5 }]) {
        const result = await mcpCallTool(app, apiKey.key, "log_time", {
          projectId,
          date: "2026-03-03",
          description: "Durée mal nommée",
          ...wrong,
        });
        expect(result.isError).toBe(true);
      }
      expect((await entriesOf(owner.userId)).length).toBe(before);
    });

    it("durationMinutes 0 ou 1441, date invalide : validation du DTO de l'UI, champs nommés sans valeur, audit VALIDATION_ERROR", async () => {
      const before = (await entriesOf(owner.userId)).length;
      const base = { projectId, date: "2026-03-04", description: "Hors bornes" };

      for (const durationMinutes of [0, 1441]) {
        const result = await mcpCallTool(app, apiKey.key, "log_time", { ...base, durationMinutes });
        expect(result.isError).toBe(true);
        expect(result.text).toBe("Paramètres invalides : durationMinutes.");
      }
      const badDate = await mcpCallTool(app, apiKey.key, "log_time", { ...base, date: "2026-13-45", durationMinutes: 30 });
      expect(badDate.text).toBe("Paramètres invalides : date.");

      expect((await entriesOf(owner.userId)).length).toBe(before);
      expect(await app.basePrisma.mcpAudit.count({ where: { orgId, tool: "log_time", outcome: "VALIDATION_ERROR" } })).toBe(3);
    });

    it("projet terminé : message D-08 exact, aucune ligne", async () => {
      const closedId = await seedProject(app, owner.cookie);
      await app.basePrisma.project.update({ where: { id: closedId }, data: { status: "COMPLETED" } });
      const before = (await entriesOf(owner.userId)).length;

      const result = await mcpCallTool(app, apiKey.key, "log_time", {
        projectId: closedId,
        date: "2026-03-05",
        durationMinutes: 30,
        description: "Projet clos",
      });

      expect(result.isError).toBe(true);
      expect(result.text).toBe(REFUSED);
      expect((await entriesOf(owner.userId)).length).toBe(before);
    });

    it("projet d'une autre org : message d'introuvable ; identifiant mal formé : validation", async () => {
      const foreignProject = await seedProject(app, stranger.cookie);
      const args = { date: "2026-03-06", durationMinutes: 30, description: "Intrusion" };

      const foreign = await mcpCallTool(app, apiKey.key, "log_time", { ...args, projectId: foreignProject });
      expect(foreign.isError).toBe(true);
      expect(foreign.text).toBe("Élément introuvable.");
      const malformed = await mcpCallTool(app, apiKey.key, "log_time", { ...args, projectId: "pas-un-uuid" });
      expect(malformed.isError).toBe(true);
      expect(malformed.text).toBe("Paramètres invalides : projectId.");
      expect(await app.basePrisma.timeEntry.count({ where: { description: "Intrusion" } })).toBe(0);
    });

    it("clé sans utilisateur : refus lecture seule, aucune ligne", async () => {
      const keyless = (await createMcpApiKey(app, orgId, null)).key;
      const before = await app.basePrisma.timeEntry.count({ where: { orgId } });

      const result = await mcpCallTool(app, keyless, "log_time", {
        projectId,
        date: "2026-03-07",
        durationMinutes: 30,
        description: "Sans utilisateur",
      });

      expect(result.isError).toBe(true);
      expect(result.text).toBe(READ_ONLY_MESSAGE);
      expect(await app.basePrisma.timeEntry.count({ where: { orgId } })).toBe(before);
    });
  });

  describe("factures : mêmes services que POST /api/invoices (D-09, D-10)", () => {
    const NOT_DRAFT =
      "Ce document n'est plus un brouillon : l'assistant ne peut pas le modifier. Modifiez-le dans Kessel.";
    const FREE_LINES = [
      { description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2 },
      { description: "Déplacement", quantity: "1", unitPrice: "40", vatRate: 0.1 },
    ];
    // Identifiants, numéros et horodatages exclus de la comparaison (propres à chaque facture).
    const VOLATILE_KEYS = new Set(["id", "invoiceId", "invoiceNumber", "createdAt", "updatedAt"]);
    let clientId: string;

    const webCreate = (body: unknown) =>
      fetch(`${app.baseUrl}/api/invoices`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: owner.cookie },
        body: JSON.stringify(body),
      });

    // Forme comparable : dates en ISO, Decimal en chaîne, clés volatiles retirées.
    function normalize(value: unknown): unknown {
      if (Array.isArray(value)) return value.map(normalize);
      if (value instanceof Date) return value.toISOString();
      if (value !== null && typeof value === "object") {
        const plain = Object.getPrototypeOf(value) === Object.prototype;
        if (!plain) return String(value);
        return Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !VOLATILE_KEYS.has(key))
            .map(([key, entry]) => [key, normalize(entry)]),
        );
      }
      return value;
    }

    const readInvoice = (id: string) =>
      app.basePrisma.invoice.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { position: "asc" } } } });

    beforeAll(async () => {
      await seedIssuableIdentity(app, orgId);
      clientId = await createIssuableClient(app, orgId);
    });

    it("mêmes entrées, même facture : lignes, TVA par ligne et identité légale identiques à POST /api/invoices", async () => {
      const dueDate = "2035-01-01T00:00:00.000Z";
      const web = await webCreate({
        projectId,
        clientOrgId: clientId,
        dueDate,
        freeLines: FREE_LINES.map((line, position) => ({ ...line, sourceType: "FREE", position })),
      });
      expect(web.status).toBe(201);
      const webInvoice = (await web.json()) as { id: string };

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", {
        projectId,
        clientOrgId: clientId,
        dueDate,
        freeLines: FREE_LINES,
        status: "ISSUED",
      });

      expect(mcp.isError, mcp.text).toBe(false);
      expect(mcp.text).toContain("Brouillon créé.");
      const invoiceId = (mcp.data as { invoiceId: string }).invoiceId;
      expect(invoiceId).not.toBe(webInvoice.id);
      const fromMcp = await readInvoice(invoiceId);
      expect(fromMcp.status).toBe("DRAFT");
      expect(fromMcp.lines).toHaveLength(2);
      expect(normalize(fromMcp)).toEqual(normalize(await readInvoice(webInvoice.id)));
      const audit = await app.basePrisma.mcpAudit.findMany({ where: { orgId, tool: "create_invoice_draft", targetId: invoiceId } });
      expect(audit).toHaveLength(1);
    });

    it("budget déjà facturé : même refus que l'interface, aucune facture", async () => {
      const budgetProject = await seedProject(app, owner.cookie);
      const first = await webCreate({ projectId: budgetProject, clientOrgId: clientId, budgetLines: true });
      expect(first.status).toBe(201);
      const refusedByWeb = await webCreate({ projectId: budgetProject, clientOrgId: clientId, budgetLines: true });
      expect(refusedByWeb.status).toBeGreaterThanOrEqual(400);
      const webMessage = ((await refusedByWeb.json()) as { message: string }).message;
      const before = await app.basePrisma.invoice.count({ where: { orgId } });

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", {
        projectId: budgetProject,
        clientOrgId: clientId,
        budgetLines: true,
      });

      expect(mcp.isError).toBe(true);
      expect(mcp.text).toBe(webMessage);
      expect(await app.basePrisma.invoice.count({ where: { orgId } })).toBe(before);
    });

    it("temps approuvé : réclamé par le brouillon comme par l'interface, facturé une seule fois", async () => {
      const entry = await app.basePrisma.timeEntry.create({
        data: {
          orgId,
          projectId,
          userId: owner.userId,
          date: new Date("2026-03-09T00:00:00.000Z"),
          durationMinutes: 60,
          hourlyRate: "80",
          status: "APPROVED",
          billable: true,
          description: "Temps à facturer",
        },
      });

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", {
        projectId,
        clientOrgId: clientId,
        timeEntryIds: [entry.id],
      });

      expect(mcp.isError, mcp.text).toBe(false);
      const invoiceId = (mcp.data as { invoiceId: string }).invoiceId;
      const claimed = await app.basePrisma.timeEntry.findUniqueOrThrow({ where: { id: entry.id } });
      expect(claimed.invoiceId).toBe(invoiceId);
      expect((await readInvoice(invoiceId)).lines.map((line) => line.timeEntryId)).toEqual([entry.id]);
    });

    it("acompte inconnu : même refus que l'interface, aucune facture", async () => {
      const depositRefs = [{ kind: "INVOICE", id: UNKNOWN_DEPOSIT_ID }];
      const refusedByWeb = await webCreate({ projectId, clientOrgId: clientId, depositRefs });
      expect(refusedByWeb.status).toBeGreaterThanOrEqual(400);
      const webMessage = ((await refusedByWeb.json()) as { message: string }).message;
      const before = await app.basePrisma.invoice.count({ where: { orgId } });

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", { projectId, clientOrgId: clientId, depositRefs });

      expect(mcp.isError).toBe(true);
      expect(mcp.text).toBe(webMessage);
      expect(await app.basePrisma.invoice.count({ where: { orgId } })).toBe(before);
    });

    it("MAX_DEPOSIT_REFS + 1 références : refus de la validation d'entrée de l'outil, pas du service, aucune facture (03 IN-05)", async () => {
      const depositRefs = Array.from({ length: MAX_DEPOSIT_REFS + 1 }, () => ({ kind: "INVOICE", id: UNKNOWN_DEPOSIT_ID }));
      const before = await app.basePrisma.invoice.count({ where: { orgId } });

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", { projectId, clientOrgId: clientId, depositRefs });

      expect(mcp.isError).toBe(true);
      expect(mcp.text).toContain("Input validation error");
      expect(mcp.text).toContain(`<=${MAX_DEPOSIT_REFS}`);
      expect(mcp.text).not.toMatch(/Références d'acompte invalides|Invalid deposit references|Élément introuvable/);
      expect(await app.basePrisma.invoice.count({ where: { orgId } })).toBe(before);
    });

    it("MAX_DEPOSIT_REFS références : passent la validation d'entrée, le service refuse les identifiants inconnus", async () => {
      const depositRefs = Array.from({ length: MAX_DEPOSIT_REFS }, () => ({ kind: "INVOICE", id: UNKNOWN_DEPOSIT_ID }));

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", { projectId, clientOrgId: clientId, depositRefs });

      expect(mcp.isError).toBe(true);
      expect(mcp.text).not.toContain("Input validation error");
      expect(mcp.text).not.toMatch(/depositRefs/);
    });

    it("client d'une autre org : message d'introuvable, aucune facture", async () => {
      const foreignClient = await createIssuableClient(app, otherOrgId);
      const before = await app.basePrisma.invoice.count({ where: { orgId } });

      const mcp = await mcpCallTool(app, apiKey.key, "create_invoice_draft", {
        projectId,
        clientOrgId: foreignClient,
        freeLines: FREE_LINES,
      });

      expect(mcp.isError).toBe(true);
      expect(mcp.text).toBe("Élément introuvable.");
      expect(await app.basePrisma.invoice.count({ where: { orgId } })).toBe(before);
    });

    it("update_invoice_draft : brouillon modifié, facture émise refusée (D-10) et inchangée", async () => {
      const created = await mcpCallTool(app, apiKey.key, "create_invoice_draft", {
        projectId,
        clientOrgId: clientId,
        freeLines: FREE_LINES,
      });
      const invoiceId = (created.data as { invoiceId: string }).invoiceId;

      const updated = await mcpCallTool(app, apiKey.key, "update_invoice_draft", {
        invoiceId,
        dueDate: "2036-02-02T00:00:00.000Z",
        freeLines: [{ description: "Seule ligne", quantity: "3", unitPrice: "10", vatRate: 0.2 }],
      });
      expect(updated.isError, updated.text).toBe(false);
      const edited = await readInvoice(invoiceId);
      expect(edited.lines.map((line) => line.description)).toEqual(["Seule ligne"]);

      await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "ISSUED" } });
      const before = await readInvoice(invoiceId);
      const refused = await mcpCallTool(app, apiKey.key, "update_invoice_draft", {
        invoiceId,
        freeLines: [{ description: "Ne doit pas passer", quantity: "1", unitPrice: "1", vatRate: 0.2 }],
      });
      expect(refused.isError).toBe(true);
      expect(refused.text).toBe(NOT_DRAFT);
      expect(normalize(await readInvoice(invoiceId))).toEqual(normalize(before));
    });
  });

  describe("client officiel (@modelcontextprotocol/client) : trois brouillons dans l'org de la connexion (AI-SPEC E11)", () => {
    it("list_proposals, create_proposal_draft, log_time, create_invoice_draft : exactement 3 nouvelles lignes", async () => {
      const key = (await createMcpApiKey(app, orgId, owner.userId)).key;
      const { client } = await connectMcpClient(app, key);
      const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
        expect(result.isError ?? false, text).toBe(false);
        return text;
      };
      const counts = async () => ({
        proposals: await app.basePrisma.proposal.count({ where: { orgId } }),
        entries: await app.basePrisma.timeEntry.count({ where: { orgId } }),
        invoices: await app.basePrisma.invoice.count({ where: { orgId } }),
      });
      const clientId = await createIssuableClient(app, orgId);
      const before = await counts();

      try {
        await call("list_proposals", {});
        await call("create_proposal_draft", {
          dealId,
          title: "Brouillon du client officiel",
          sections: [{ heading: "Offre", paragraphs: ["Texte."] }],
          lines: [{ description: "Prestation", quantity: 1, unitPrice: 100 }],
        });
        await call("log_time", { projectId, date: "2026-03-10", durationMinutes: 45, description: "Client officiel" });
        await call("create_invoice_draft", {
          projectId,
          clientOrgId: clientId,
          freeLines: [{ description: "Prestation", quantity: "1", unitPrice: "100", vatRate: 0.2 }],
        });
      } finally {
        await client.close();
      }

      const after = await counts();
      expect(after).toEqual({ proposals: before.proposals + 1, entries: before.entries + 1, invoices: before.invoices + 1 });
    });
  });
});
