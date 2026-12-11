import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InvoiceBankInfoDto, InvoiceListItemDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { createMcpApiKey, createTestOrg, mcpCallTool } from "../test-helpers/mcp-client";

// e2e BANK-05 côté assistant : get_invoice et list_invoices portent la fraîcheur du relevé et le virement en attente,
// jamais le libellé ni le nom du payeur du crédit. Postgres RÉEL, aucun mock.

const DUE_DAY = "2030-01-01";
const DAY_BEFORE_DUE = "2029-12-31";
const SECRET_LABEL = "LIBELLE-SECRET-TEST";
const SECRET_PAYER = "PAYEUR-SECRET-TEST";

// Une ligne libre : HT 100, TVA 20 % -> TTC 120.
const DRAFT_BODY = {
  dueDate: `${DUE_DAY}T00:00:00.000Z`,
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

interface InvoiceDetail {
  id: string;
  bank: InvoiceBankInfoDto;
}
interface InvoicePage {
  items: InvoiceListItemDto[];
}

describe("e2e outils MCP de facture : état bancaire (BANK-05)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let key: string;
  let clientId: string;
  let pendingInvoice: string;
  let plainInvoice: string;

  async function issuedInvoice(): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: owner.cookie },
    });
    expect(issue.status).toBe(201);
    return id;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });

    owner = await signup(app, "bank-mcp-owner");
    orgId = await createTestOrg(app, owner.cookie, "BankMcpOrg");
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
    key = (await createMcpApiKey(app, orgId, owner.userId)).key;

    pendingInvoice = await issuedInvoice();
    plainInvoice = await issuedInvoice();

    const statement = await app.basePrisma.bankStatementImport.create({
      data: {
        orgId,
        format: "CSV",
        periodFrom: new Date(`${DAY_BEFORE_DUE}T00:00:00.000Z`),
        periodTo: new Date(`${DAY_BEFORE_DUE}T00:00:00.000Z`),
        creditCount: 1,
        createdById: owner.userId,
      },
    });
    await app.basePrisma.bankTransaction.create({
      data: {
        orgId,
        importId: statement.id,
        valueDate: new Date(`${DAY_BEFORE_DUE}T00:00:00.000Z`),
        amountCents: 12_000,
        label: SECRET_LABEL,
        payerName: SECRET_PAYER,
        fingerprint: `bank-mcp-${orgId}-1`,
        status: "SUGGESTED",
        invoiceId: pendingInvoice,
      },
    });

    // Autre org : un crédit qui pointe sur la facture de l'org A ne doit rien changer à ce qu'elle lit.
    const ownerB = await signup(app, "bank-mcp-owner-b");
    const orgB = await createTestOrg(app, ownerB.cookie, "BankMcpOrgB");
    const importB = await app.basePrisma.bankStatementImport.create({
      data: {
        orgId: orgB,
        format: "CSV",
        periodTo: new Date("2031-06-30T00:00:00.000Z"),
        creditCount: 1,
        createdById: ownerB.userId,
      },
    });
    await app.basePrisma.bankTransaction.create({
      data: {
        orgId: orgB,
        importId: importB.id,
        valueDate: new Date("2031-06-30T00:00:00.000Z"),
        amountCents: 12_000,
        label: SECRET_LABEL,
        payerName: SECRET_PAYER,
        fingerprint: `bank-mcp-${orgB}-1`,
        status: "SUGGESTED",
        invoiceId: plainInvoice,
      },
    });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("get_invoice : état bancaire sans libellé ni nom de payeur", async () => {
    const result = await mcpCallTool(app, key, "get_invoice", { invoiceId: pendingInvoice });

    expect(result.isError).toBe(false);
    const detail = result.data as InvoiceDetail;
    expect(detail.bank).toEqual({
      statementUpTo: DAY_BEFORE_DUE,
      transferPending: true,
      statementBeforeDueDate: true,
    });
    expect(result.text).not.toContain(SECRET_LABEL);
    expect(result.text).not.toContain(SECRET_PAYER);
  });

  it("get_invoice : le crédit d'une autre org ne fait pas passer la facture en attente", async () => {
    const result = await mcpCallTool(app, key, "get_invoice", { invoiceId: plainInvoice });

    const detail = result.data as InvoiceDetail;
    expect(detail.bank.transferPending).toBe(false);
    expect(detail.bank.statementUpTo).toBe(DAY_BEFORE_DUE);
    expect(result.text).not.toContain(SECRET_PAYER);
  });

  it("list_invoices : bankTransferPending vrai pour la facture avec crédit, faux pour l'autre", async () => {
    const result = await mcpCallTool(app, key, "list_invoices");

    expect(result.isError).toBe(false);
    const { items } = result.data as InvoicePage;
    expect(items.find((item) => item.id === pendingInvoice)?.bankTransferPending).toBe(true);
    expect(items.find((item) => item.id === plainInvoice)?.bankTransferPending).toBe(false);
    expect(result.text).not.toContain(SECRET_LABEL);
    expect(result.text).not.toContain(SECRET_PAYER);
  });

  it("GET /api/invoices : les éléments de la liste web portent bankTransferPending", async () => {
    const res = await fetch(`${app.baseUrl}/api/invoices`, { headers: { cookie: owner.cookie } });

    expect(res.status).toBe(200);
    const items = (await res.json()) as InvoiceListItemDto[];
    expect(items.find((item) => item.id === pendingInvoice)?.bankTransferPending).toBe(true);
    expect(items.find((item) => item.id === plainInvoice)?.bankTransferPending).toBe(false);
  });
});
