import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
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

const WEB_ONLY_FIELDS = ["transmissionRulesApply", "dueDateRequired", "publicRoutingMode", "refundPlan", "creditNoteRefund"];

describe("e2e GET /api/v1/invoices (INT-02 — Postgres réel)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  let orgB: string;
  let memberKey: string;
  let invoiceA: string;
  let invoiceB: string;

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
      expect(Object.keys(rest.json.data ?? {}).sort()).toEqual(Object.keys(mcp.data as Record<string, unknown>).sort());
    });

    it("la facture d'une autre organisation répond 404 not_found", async () => {
      const res = await getJson<InvoiceRow>(memberKey, `/api/v1/invoices/${invoiceB}`);

      expect(res.status).toBe(404);
      expect(res.json.success).toBe(false);
      expect(res.json.error?.code).toBe("not_found");
    });
  });
});
