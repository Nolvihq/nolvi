import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { seedProject, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool, mcpRpc } from "../test-helpers/mcp-client";

// e2e des outils de lecture MCP du plan 08 : factures, temps, rentabilité, deals, grille tarifaire.
// Un seul bootTestApp pour la spec (règle du harnais), Postgres réel, aucun mock.

const NOT_FOUND = "Élément introuvable.";
const MINUTES = 90;

interface Page<T> {
  items: T[];
  page: number;
  total: number;
  hasMore: boolean;
}
interface InvoiceItem {
  id: string;
}
interface BillableList {
  items: Array<{ id: string; durationMinutes: number }>;
  truncated: boolean;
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

describe("e2e outils de lecture MCP (MCP-01, plan 08)", () => {
  let app: TestApp;
  let ownerA: SignedUp;
  let ownerB: SignedUp;
  let orgA: string;
  let orgB: string;
  let keyA: string;
  let projectA: string;
  let invoiceA: string;
  let invoiceB: string;
  let approvedEntryA: string;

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
    app = await bootTestApp();

    ownerA = await signup(app, "rt-owner-a");
    orgA = await createTestOrg(app, ownerA.cookie, "RtOrgA");
    await seedIssuableIdentity(app, orgA);
    projectA = await seedProject(app, ownerA.cookie);
    invoiceA = await createDraft(ownerA, await createIssuableClient(app, orgA));
    keyA = (await createMcpApiKey(app, orgA, ownerA.userId)).key;

    ownerB = await signup(app, "rt-owner-b");
    orgB = await createTestOrg(app, ownerB.cookie, "RtOrgB");
    await seedIssuableIdentity(app, orgB);
    invoiceB = await createDraft(ownerB, await createIssuableClient(app, orgB));

    const project = await app.basePrisma.project.findFirstOrThrow({ where: { id: projectA } });
    approvedEntryA = (
      await app.basePrisma.timeEntry.create({
        data: {
          orgId: orgA,
          projectId: projectA,
          userId: ownerA.userId,
          date: new Date("2026-03-02T00:00:00.000Z"),
          durationMinutes: MINUTES,
          hourlyRate: project.hourlyRate ?? "80",
          status: "APPROVED",
        },
      })
    ).id;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("factures (tracer)", () => {
    it("list_invoices contient la facture de l'org et jamais celle d'une autre", async () => {
      const result = await mcpCallTool(app, keyA, "list_invoices");
      expect(result.isError).toBe(false);
      const ids = (result.data as Page<InvoiceItem>).items.map((invoice) => invoice.id);
      expect(ids).toContain(invoiceA);
      expect(ids).not.toContain(invoiceB);
    });

    it("get_invoice renvoie le détail d'une facture de l'org", async () => {
      const result = await mcpCallTool(app, keyA, "get_invoice", { invoiceId: invoiceA });
      expect(result.isError).toBe(false);
      expect((result.data as InvoiceItem).id).toBe(invoiceA);
    });

    it("get_invoice sur la facture d'une autre org : message d'introuvable", async () => {
      const result = await mcpCallTool(app, keyA, "get_invoice", { invoiceId: invoiceB });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(NOT_FOUND);
    });

    it("get_invoice avec un identifiant non UUID : même message", async () => {
      const result = await mcpCallTool(app, keyA, "get_invoice", { invoiceId: "abc" });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(NOT_FOUND);
    });

    it("list_billable_time renvoie les saisies approuvées non facturées d'un projet de l'org", async () => {
      const result = await mcpCallTool(app, keyA, "list_billable_time", { projectId: projectA });
      expect(result.isError).toBe(false);
      const entries = (result.data as BillableList).items;
      expect(entries.map((entry) => entry.id)).toContain(approvedEntryA);
    });

    it("tools/list expose les outils de facturation en lecture seule", async () => {
      const list = await mcpRpc(app, keyA, "tools/list");
      const tools = (list.result?.tools ?? []) as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
      for (const name of ["list_invoices", "get_invoice", "list_billable_time"]) {
        expect(tools.find((tool) => tool.name === name)?.annotations?.readOnlyHint, name).toBe(true);
      }
    });
  });
});
