import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool } from "../test-helpers/mcp-client";

// e2e INT-02 (côté factures) : GET /api/v1/invoices et GET /api/v1/invoices/:id par clé API, Postgres réel, aucun mock.
//
// Prouve : la lecture REST renvoie exactement les champs que les outils MCP list_invoices et get_invoice donnent à
// un assistant (même filtre), rien de plus ; aucune route d'écriture ; l'isolation entre organisations ; le garde du
// créateur de la clé aligné sur le MCP (ex-membre 403, lecteur et clé historique en lecture).
// Limite de débit relevée avant le boot : la spec enchaîne bien plus de 100 appels par minute.

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
  meta?: { total: number; page: number; limit: number };
}

interface InvoiceRow {
  id: string;
  status: string;
  projectId: string | null;
}

interface McpPage {
  items: Array<Record<string, unknown>>;
}

const DRAFT_BODY = {
  dueDate: "2035-01-01T00:00:00.000Z",
  freeLines: [
    {
      sourceType: "FREE",
      description: "Prestation de conseil",
      quantity: "2",
      unitPrice: "50",
      vatRate: 0.2,
      position: 0,
    },
  ],
};

// `bank` : l'état bancaire est lu par les assistants MCP, l'API REST publique reste figée (v1.4 P5).
const WEB_ONLY_FIELDS = [
  "transmissionRulesApply",
  "dueDateRequired",
  "publicRoutingMode",
  "refundPlan",
  "creditNoteRefund",
  "bank",
];

describe("e2e GET /api/v1/invoices (INT-02 — Postgres réel)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  let orgB: string;
  let memberKey: string;
  let ownerKey: string;
  let viewerKey: string;
  let legacyKey: string;
  let invoiceA: string;
  let invoiceB: string;
  let overdueInvoice: string;
  let projectInvoice: string;
  let projectId: string;

  function headers(key: string): Record<string, string> {
    return { Authorization: `Bearer ${key}`, "content-type": "application/json" };
  }

  async function getJson<T>(key: string, path: string): Promise<{ status: number; json: Envelope<T> }> {
    const res = await fetch(`${app.baseUrl}${path}`, { headers: headers(key) });
    return { status: res.status, json: (await res.json()) as Envelope<T> };
  }

  async function createDraft(owner: SignedUp, clientId: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  beforeAll(async () => {
    process.env.API_RATE_LIMIT_PER_MIN = "1000";
    app = await bootTestApp();

    ownerA = await signup(app, "inv-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "InvOrgA");
    await seedIssuableIdentity(app, orgA);
    invoiceA = await createDraft(ownerA, await createIssuableClient(app, orgA));

    ownerB = await signup(app, "inv-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "InvOrgB");
    await seedIssuableIdentity(app, orgB);
    invoiceB = await createDraft(ownerB, await createIssuableClient(app, orgB));

    const member = await signup(app, "inv-member-a");
    await addMember(app, ownerA.cookie, orgA, member.userId, "member");
    memberKey = (await createMcpApiKey(app, orgA, member.userId)).key;
    ownerKey = (await createMcpApiKey(app, orgA, ownerA.userId)).key;
    const viewer = await signup(app, "inv-viewer-a");
    await addMember(app, ownerA.cookie, orgA, viewer.userId, "viewer");
    viewerKey = (await createMcpApiKey(app, orgA, viewer.userId)).key;
    legacyKey = (await createMcpApiKey(app, orgA, null)).key;

    // Une facture émise puis en retard, une facture rattachée à un projet : trois factures dans l'org A.
    const clientA = await createIssuableClient(app, orgA);
    overdueInvoice = await createDraft(ownerA, clientA);
    const issued = await fetch(`${app.baseUrl}/api/invoices/${overdueInvoice}/issue`, {
      method: "POST",
      headers: { cookie: ownerA.cookie },
    });
    expect(issued.status).toBe(201);
    await app.basePrisma.invoice.update({ where: { id: overdueInvoice }, data: { dueDate: new Date("2020-01-01T00:00:00.000Z") } });
    projectId = await seedProject(app, ownerA.cookie);
    projectInvoice = await createDraft(ownerA, clientA);
    await app.basePrisma.invoice.update({ where: { id: projectInvoice }, data: { projectId } });
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer : lecture d'une facture par id", () => {
    it("la clé d'un membre lit le détail d'une facture de son organisation", async () => {
      // Act
      const res = await getJson<InvoiceRow>(memberKey, `/api/v1/invoices/${invoiceA}`);

      // Assert
      expect(res.status).toBe(200);
      expect(res.json.success).toBe(true);
      expect(res.json.data?.id).toBe(invoiceA);
    });

    it("le détail n'expose aucun champ réservé au web", async () => {
      const res = await getJson<Record<string, unknown>>(memberKey, `/api/v1/invoices/${invoiceA}`);

      for (const field of WEB_ONLY_FIELDS) expect(res.json.data, field).not.toHaveProperty(field);
    });

    it("les clés du détail REST sont celles de get_invoice du MCP pour la même facture et la même clé", async () => {
      // Arrange
      const rest = await getJson<Record<string, unknown>>(memberKey, `/api/v1/invoices/${invoiceA}`);
      const mcp = await mcpCallTool(app, memberKey, "get_invoice", { invoiceId: invoiceA });

      // Assert
      expect(mcp.isError).toBe(false);
      // `bank` est la seule différence voulue : l'état bancaire n'est lu que par les assistants MCP.
      const mcpKeys = Object.keys(mcp.data as Record<string, unknown>).filter((key) => key !== "bank");
      expect(Object.keys(rest.json.data ?? {}).sort()).toEqual(mcpKeys.sort());
    });

    it("la facture d'une autre organisation répond 404 not_found", async () => {
      const res = await getJson<InvoiceRow>(memberKey, `/api/v1/invoices/${invoiceB}`);

      expect(res.status).toBe(404);
      expect(res.json.success).toBe(false);
      expect(res.json.error?.code).toBe("not_found");
    });
  });

  describe("liste des factures", () => {
    it("la clé d'un membre liste les factures de son organisation, les plus récentes d'abord, sans celles d'une autre", async () => {
      // Act
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices");

      // Assert
      expect(res.status).toBe(200);
      expect(res.json.success).toBe(true);
      expect(res.json.data?.map((invoice) => invoice.id)).toEqual([projectInvoice, overdueInvoice, invoiceA]);
      expect(res.json.data?.map((invoice) => invoice.id)).not.toContain(invoiceB);
      expect(res.json.meta).toEqual({ total: 3, page: 1, limit: 20 });
    });

    it("aucun élément ne porte de résumé de transmission et les clés sont celles de list_invoices du MCP", async () => {
      // Arrange
      const rest = await getJson<Array<Record<string, unknown>>>(memberKey, "/api/v1/invoices");
      const mcp = await mcpCallTool(app, memberKey, "list_invoices");

      // Assert
      expect(mcp.isError).toBe(false);
      const mcpItems = (mcp.data as McpPage).items;
      expect(rest.json.data).toHaveLength(mcpItems.length);
      for (const item of rest.json.data ?? []) {
        expect(item).not.toHaveProperty("transmission");
        expect(item).not.toHaveProperty("bankTransferPending");
        const twin = mcpItems.find((candidate) => candidate.id === item.id);
        const twinKeys = Object.keys(twin ?? {}).filter((key) => key !== "bankTransferPending");
        expect(Object.keys(item).sort()).toEqual(twinKeys.sort());
      }
    });

    it("overdueOnly=true ne renvoie que la facture émise en retard", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?overdueOnly=true");

      expect(res.status).toBe(200);
      expect(res.json.data?.map((invoice) => invoice.id)).toEqual([overdueInvoice]);
    });

    it("overdueOnly=false renvoie toutes les factures, brouillons compris", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?overdueOnly=false");

      expect(res.status).toBe(200);
      expect(res.json.meta?.total).toBe(3);
    });

    it("overdueOnly=yes répond 400", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?overdueOnly=yes");

      expect(res.status).toBe(400);
    });

    it("projectId filtre sur le projet", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, `/api/v1/invoices?projectId=${projectId}`);

      expect(res.status).toBe(200);
      expect(res.json.data?.map((invoice) => invoice.id)).toEqual([projectInvoice]);
    });

    it("projectId qui n'est pas un UUID répond 400", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?projectId=abc");

      expect(res.status).toBe(400);
    });

    it("limit=500 répond 400", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?limit=500");

      expect(res.status).toBe(400);
    });

    it("page=2&limit=1 renvoie la deuxième facture et garde le même total", async () => {
      const res = await getJson<InvoiceRow[]>(memberKey, "/api/v1/invoices?page=2&limit=1");

      expect(res.status).toBe(200);
      expect(res.json.data?.map((invoice) => invoice.id)).toEqual([overdueInvoice]);
      expect(res.json.meta).toEqual({ total: 3, page: 2, limit: 1 });
    });

    it("sans en-tête Authorization : 401 avec l'enveloppe d'erreur", async () => {
      const res = await fetch(`${app.baseUrl}/api/v1/invoices`);

      expect(res.status).toBe(401);
      expect(((await res.json()) as Envelope<unknown>).success).toBe(false);
    });
  });

  describe("rôle du créateur de la clé (mêmes règles que le MCP)", () => {
    it("la clé d'un propriétaire lit la liste et le détail", async () => {
      expect((await getJson<InvoiceRow[]>(ownerKey, "/api/v1/invoices")).status).toBe(200);
      expect((await getJson<InvoiceRow>(ownerKey, `/api/v1/invoices/${invoiceA}`)).status).toBe(200);
    });

    it("la clé d'un lecteur lit la liste et le détail, mêmes données que celle d'un membre", async () => {
      // Act
      const list = await getJson<InvoiceRow[]>(viewerKey, "/api/v1/invoices");
      const detail = await getJson<InvoiceRow>(viewerKey, `/api/v1/invoices/${invoiceA}`);

      // Assert
      expect(list.status).toBe(200);
      expect(list.json.meta?.total).toBe(3);
      expect(detail.status).toBe(200);
      expect(detail.json.data?.id).toBe(invoiceA);
    });

    it("une clé historique sans utilisateur lit la liste et le détail", async () => {
      expect((await getJson<InvoiceRow[]>(legacyKey, "/api/v1/invoices")).status).toBe(200);
      expect((await getJson<InvoiceRow>(legacyKey, `/api/v1/invoices/${invoiceA}`)).status).toBe(200);
    });

    it("une clé dont le créateur a quitté l'organisation répond 403 sur la liste et sur le détail", async () => {
      // Arrange
      const leaver = await signup(app, "inv-leaver");
      await addMember(app, ownerA.cookie, orgA, leaver.userId, "member");
      const { key } = await createMcpApiKey(app, orgA, leaver.userId);
      await app.basePrisma
        .$executeRaw`DELETE FROM "member" WHERE "organizationId" = ${orgA} AND "userId" = ${leaver.userId}`;

      // Act
      const list = await getJson<InvoiceRow[]>(key, "/api/v1/invoices");
      const detail = await getJson<InvoiceRow>(key, `/api/v1/invoices/${invoiceA}`);

      // Assert
      expect(list.status).toBe(403);
      expect(list.json.error?.code).toBe("forbidden");
      expect(detail.status).toBe(403);
      expect(detail.json.error?.code).toBe("forbidden");
    });
  });

  describe("introuvable et lecture seule", () => {
    it("id inconnu, d'une autre organisation ou mal formé : le même 404", async () => {
      // Act
      const unknown = await getJson<InvoiceRow>(memberKey, "/api/v1/invoices/00000000-0000-4000-8000-000000000000");
      const foreign = await getJson<InvoiceRow>(memberKey, `/api/v1/invoices/${invoiceB}`);
      const malformed = await getJson<InvoiceRow>(memberKey, "/api/v1/invoices/abc");

      // Assert
      for (const res of [unknown, foreign, malformed]) {
        expect(res.status).toBe(404);
        expect(res.json.error?.code).toBe("not_found");
        expect(res.json.error?.message).toBe(unknown.json.error?.message);
      }
    });

    it("la liste de l'organisation B ne contient aucune facture de l'organisation A", async () => {
      const { key } = await createMcpApiKey(app, orgB, ownerB.userId);

      const res = await getJson<InvoiceRow[]>(key, "/api/v1/invoices");

      expect(res.json.data?.map((invoice) => invoice.id)).toEqual([invoiceB]);
    });

    it.each(["POST", "PATCH", "DELETE"])("%s sur /api/v1/invoices et /api/v1/invoices/:id répond 404", async (method) => {
      for (const path of ["/api/v1/invoices", `/api/v1/invoices/${invoiceA}`]) {
        const res = await fetch(`${app.baseUrl}${path}`, {
          method,
          headers: headers(memberKey),
          body: method === "DELETE" ? undefined : JSON.stringify({}),
        });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    });
  });
});
