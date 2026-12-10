import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankTransactionListDto, InvoiceDetailDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-05 et BANK-06 : l'état bancaire d'une facture (relevé pris en compte jusqu'au, virement en attente de
// validation, relevé antérieur à l'échéance) est calculé par le serveur, isolé par org. Postgres RÉEL, aucun mock.

const CREATE_ORG = "/api/auth/organization/create";
const DUE_DAY = "2030-01-01";
const DAY_BEFORE_DUE = "2029-12-31";

// Une ligne libre : HT 100, TVA 20 % -> TTC 120.
const LINES = [
  {
    sourceType: "FREE",
    description: "Prestation de conseil",
    quantity: "2",
    unitPrice: "50",
    vatRate: 0.2,
    position: 0,
  },
];

interface TestOrg {
  cookie: string;
  userId: string;
  orgId: string;
  clientId: string;
}

describe("e2e BANK-05 : état bancaire du détail facture (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let counter = 0;

  async function newOrg(label: string): Promise<TestOrg> {
    const user = await signup(app, label);
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: user.cookie },
      body: JSON.stringify({ name: label, slug: `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, user.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    const clientId = await createIssuableClient(app, orgId);
    return { cookie: user.cookie, userId: user.userId, orgId, clientId };
  }

  async function createDraft(org: TestOrg, withDueDate = true): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({
        ...(withDueDate ? { dueDate: `${DUE_DAY}T00:00:00.000Z` } : {}),
        freeLines: LINES,
        clientOrgId: org.clientId,
      }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function issuedInvoice(org: TestOrg): Promise<string> {
    const id = await createDraft(org);
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: org.cookie },
    });
    expect(res.status).toBe(201);
    return id;
  }

  async function detail(cookie: string, id: string): Promise<InvoiceDetailDto> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as InvoiceDetailDto;
  }

  async function seedImport(orgId: string, userId: string, periodTo: string, accountLabel?: string): Promise<string> {
    const row = await app.basePrisma.bankStatementImport.create({
      data: {
        orgId,
        format: "CSV",
        accountLabel: accountLabel ?? null,
        periodFrom: new Date(`${periodTo}T00:00:00.000Z`),
        periodTo: new Date(`${periodTo}T00:00:00.000Z`),
        creditCount: 1,
        createdById: userId,
      },
    });
    return row.id;
  }

  async function seedCredit(
    orgId: string,
    importId: string,
    invoiceId: string | null,
    status: "UNMATCHED" | "SUGGESTED" | "CONFIRMED" | "IGNORED",
  ): Promise<string> {
    counter += 1;
    const row = await app.basePrisma.bankTransaction.create({
      data: {
        orgId,
        importId,
        valueDate: new Date(`${DAY_BEFORE_DUE}T00:00:00.000Z`),
        amountCents: 12_000,
        label: `VIR TEST ${counter}`,
        payerName: "Payeur de test",
        fingerprint: `bank-info-${orgId}-${counter}`,
        status,
        invoiceId,
      },
    });
    return row.id;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("organisation sans relevé : aucune date, aucun virement en attente, pas d'avertissement", async () => {
    const org = await newOrg("bank-info-empty");
    const id = await issuedInvoice(org);

    expect((await detail(org.cookie, id)).bank).toEqual({
      statementUpTo: null,
      transferPending: false,
      statementBeforeDueDate: false,
    });
  });

  it("relevé la veille de l'échéance : avertissement ; le relevé le plus récent l'emporte", async () => {
    const org = await newOrg("bank-info-fresh");
    const id = await issuedInvoice(org);

    await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE);
    expect((await detail(org.cookie, id)).bank).toEqual({
      statementUpTo: DAY_BEFORE_DUE,
      transferPending: false,
      statementBeforeDueDate: true,
    });

    await seedImport(org.orgId, org.userId, DUE_DAY);
    expect((await detail(org.cookie, id)).bank).toEqual({
      statementUpTo: DUE_DAY,
      transferPending: false,
      statementBeforeDueDate: false,
    });
  });

  it("deux comptes : la fraîcheur est celle du compte le moins à jour, sur la facture comme sur la liste Banque (WR-04)", async () => {
    const org = await newOrg("bank-info-accounts");
    const id = await issuedInvoice(org);
    const bankList = async (): Promise<BankTransactionListDto> => {
      const res = await fetch(`${app.baseUrl}/api/banking/transactions`, { headers: { cookie: org.cookie } });
      expect(res.status).toBe(200);
      return (await res.json()) as BankTransactionListDto;
    };

    await seedImport(org.orgId, org.userId, DUE_DAY, "FR76 **** 0001");
    await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE, "FR76 **** 0002");

    expect((await detail(org.cookie, id)).bank).toEqual({
      statementUpTo: DAY_BEFORE_DUE,
      transferPending: false,
      statementBeforeDueDate: true,
    });
    expect((await bankList()).statementUpTo).toBe(DAY_BEFORE_DUE);

    await seedImport(org.orgId, org.userId, DUE_DAY, "FR76 **** 0002");
    expect((await detail(org.cookie, id)).bank.statementUpTo).toBe(DUE_DAY);
    expect((await bankList()).statementUpTo).toBe(DUE_DAY);
  });

  it("crédit SUGGESTED lié : virement en attente ; IGNORED : plus ; CONFIRMED : plus non plus (seule une proposition attend)", async () => {
    const org = await newOrg("bank-info-pending");
    const id = await issuedInvoice(org);
    const importId = await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE);

    const creditId = await seedCredit(org.orgId, importId, id, "SUGGESTED");
    expect((await detail(org.cookie, id)).bank.transferPending).toBe(true);

    await app.basePrisma.bankTransaction.update({ where: { id: creditId }, data: { status: "IGNORED" } });
    expect((await detail(org.cookie, id)).bank.transferPending).toBe(false);

    // Un crédit CONFIRMED sur une facture encore émise n'existe pas en production (il est réservé dans la transaction
    // qui paie la facture) : seul SUGGESTED compte comme virement en attente.
    await app.basePrisma.bankTransaction.update({ where: { id: creditId }, data: { status: "CONFIRMED" } });
    expect((await detail(org.cookie, id)).bank.transferPending).toBe(false);
  });

  it("facture marquée payée : plus de virement en attente", async () => {
    const org = await newOrg("bank-info-paid");
    const id = await issuedInvoice(org);
    const importId = await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE);
    await seedCredit(org.orgId, importId, id, "SUGGESTED");
    expect((await detail(org.cookie, id)).bank.transferPending).toBe(true);

    const res = await fetch(`${app.baseUrl}/api/invoices/${id}/mark-paid`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ method: "TRANSFER" }),
    });
    expect(res.status).toBe(200);

    expect((await detail(org.cookie, id)).bank.transferPending).toBe(false);
  });

  it("brouillon : jamais de virement en attente ; sans échéance, pas d'avertissement", async () => {
    const org = await newOrg("bank-info-draft");
    const importId = await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE);

    const withoutDue = await createDraft(org, false);
    await seedCredit(org.orgId, importId, withoutDue, "SUGGESTED");
    expect((await detail(org.cookie, withoutDue)).bank).toEqual({
      statementUpTo: DAY_BEFORE_DUE,
      transferPending: false,
      statementBeforeDueDate: false,
    });

    const withDue = await createDraft(org);
    expect((await detail(org.cookie, withDue)).bank.statementBeforeDueDate).toBe(true);
  });

  it("autre org (BANK-06) : un import plus récent et un crédit pointant sur la facture ne changent rien", async () => {
    const orgA = await newOrg("bank-info-iso-a");
    const orgB = await newOrg("bank-info-iso-b");
    const id = await issuedInvoice(orgA);

    const importB = await seedImport(orgB.orgId, orgB.userId, "2031-06-30");
    await seedCredit(orgB.orgId, importB, id, "SUGGESTED");

    expect((await detail(orgA.cookie, id)).bank).toEqual({
      statementUpTo: null,
      transferPending: false,
      statementBeforeDueDate: false,
    });
  });

  it("viewer : lit le bloc bancaire, une date et deux booléens", async () => {
    const org = await newOrg("bank-info-viewer");
    const id = await issuedInvoice(org);
    const importId = await seedImport(org.orgId, org.userId, DAY_BEFORE_DUE);
    await seedCredit(org.orgId, importId, id, "SUGGESTED");

    const viewer = await signup(app, "bank-info-viewer-user");
    await addMember(app, org.cookie, org.orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, org.orgId);

    expect((await detail(viewer.cookie, id)).bank).toEqual({
      statementUpTo: DAY_BEFORE_DUE,
      transferPending: true,
      statementBeforeDueDate: true,
    });
  });
});
