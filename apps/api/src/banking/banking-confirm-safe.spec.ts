import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import frBanking from "../i18n/fr/banking.json";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-03 et BANK-04 (jonction SAFE puis validation) : un crédit certain (numéro de facture dans le libellé,
// montant au centime, facture émise unique) est enregistré SUGGESTED / SAFE à l'import sans rien payer ; l'owner le
// valide en un clic par le chemin « marquer payée » existant (virement, jour de valeur). Postgres RÉEL, aucun mock.

const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_DAY = 86_400_000;

// Une ligne libre : HT 100, TVA 20 % -> TTC 120.
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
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

const STRIPE_STUB = {
  paymentIntents: {
    create: async () => ({ id: "pi_bank_stub", client_secret: "pi_bank_stub_secret" }),
    retrieve: async (id: string) => ({ id, client_secret: `${id}_secret`, status: "requires_payment_method" }),
    cancel: async (id: string) => ({ id, status: "canceled" }),
  },
};

function shiftDay(day: string, deltaDays: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

// YYYY-MM-DD -> DD/MM/YYYY (format français des exports de banque).
function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-03 : correspondance sûre pré-cochée à l'import (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
  let memberCookie: string;
  let outsiderCookie: string;
  let orgId: string;
  let clientId: string;

  const today = parisToday(new Date());

  async function createOrgFor(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name,
        slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  // Brouillon puis émission : renvoie l'id et le numéro légal (FA-AAAA-NNNN) de la facture ISSUED.
  async function issuedInvoice(): Promise<{ id: string; invoiceNumber: string }> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ownerCookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    const issue = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(issue.status).toBe(201);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    expect(row.invoiceNumber).not.toBeNull();
    return { id, invoiceNumber: row.invoiceNumber as string };
  }

  async function importCsv(lines: string[]): Promise<BankImportResultDto> {
    const form = new FormData();
    form.append("file", new Blob([["Date;Libellé;Montant", ...lines].join("\n")], { type: "text/csv" }), "releve.csv");
    const res = await fetch(`${app.baseUrl}/api/banking/imports`, {
      method: "POST",
      headers: { cookie: ownerCookie },
      body: form,
    });
    expect(res.status).toBe(200);
    return (await res.json()) as BankImportResultDto;
  }

  // Facture émise + crédit SAFE importé : renvoie l'id de la facture et celui du crédit pré-coché.
  async function safeCredit(valueDay = today): Promise<{ invoiceId: string; transactionId: string }> {
    const invoice = await issuedInvoice();
    const body = await importCsv([`${frenchDate(valueDay)};VIR ${invoice.invoiceNumber} SARL DUPONT;120,00`]);
    expect(body.safe).toBe(1);
    const listed = await listTransactions();
    const item = listed.items.find((candidate) => candidate.label.includes(invoice.invoiceNumber));
    expect(item?.matchKind).toBe("SAFE");
    return { invoiceId: invoice.id, transactionId: item?.id as string };
  }

  function confirm(id: string, cookie: string | null = ownerCookie, body: unknown = {}): Promise<Response> {
    return fetch(`${app.baseUrl}/api/banking/transactions/${id}/confirm`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  }

  async function listTransactions(): Promise<BankTransactionListDto> {
    const res = await fetch(`${app.baseUrl}/api/banking/transactions`, { headers: { cookie: ownerCookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as BankTransactionListDto;
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: STRIPE_STUB });

    const owner = await signup(app, "bs-owner");
    ownerCookie = owner.cookie;
    orgId = await createOrgFor(ownerCookie, "SafeOrg");
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);

    const member = await signup(app, "bs-member");
    await addMember(app, ownerCookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    memberCookie = member.cookie;

    const outsider = await signup(app, "bs-outsider");
    await createOrgFor(outsider.cookie, "OutsiderSafeOrg");
    outsiderCookie = outsider.cookie;
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("import (BANK-03)", () => {
    it("un crédit certain est SUGGESTED / SAFE avec sa facture, rien n'est payé", async () => {
      const invoice = await issuedInvoice();

      const body = await importCsv([`${frenchDate(today)};VIR ${invoice.invoiceNumber} SARL DUPONT;120,00`]);

      expect(body).toMatchObject({ created: 1, safe: 1, review: 0, unmatched: 0 });
      const listed = await listTransactions();
      const item = listed.items.find((candidate) => candidate.label.includes(invoice.invoiceNumber));
      expect(item).toMatchObject({
        status: "SUGGESTED",
        matchKind: "SAFE",
        gap: null,
        confirmable: true,
        invoice: { id: invoice.id, invoiceNumber: invoice.invoiceNumber, ttcTotal: "120.00", status: "ISSUED" },
      });
      const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      expect(row.status).toBe("ISSUED");
    });

    it("un crédit de même montant sans numéro de facture dans le libellé est à vérifier, jamais pré-coché", async () => {
      const invoice = await issuedInvoice();
      // Les autres tests de l'org laissent des factures de 120,00 ouvertes : une seule doit rester candidate.
      await app.basePrisma.invoice.updateMany({
        where: { orgId, status: "ISSUED", id: { not: invoice.id } },
        data: { status: "PAID" },
      });

      const body = await importCsv([`${frenchDate(today)};VIREMENT SANS REFERENCE;120,00`]);

      expect(body).toMatchObject({ created: 1, safe: 0, review: 1, unmatched: 0 });
      const listed = await listTransactions();
      const item = listed.items.find((candidate) => candidate.label === "VIREMENT SANS REFERENCE");
      expect(item).toMatchObject({ status: "SUGGESTED", matchKind: "REVIEW", invoice: { id: invoice.id } });
    });

    it("un crédit dont le montant diffère de 16 centimes n'est pas pré-coché : à vérifier avec l'écart", async () => {
      const invoice = await issuedInvoice();

      const body = await importCsv([`${frenchDate(today)};VIR ${invoice.invoiceNumber} ECART;119,84`]);

      expect(body).toMatchObject({ created: 1, safe: 0, review: 1, unmatched: 0 });
    });
  });

  describe("validation en un clic (BANK-04)", () => {
    it("l'owner valide un crédit SAFE : crédit CONFIRMED, facture PAID par virement au jour de valeur", async () => {
      const { invoiceId, transactionId } = await safeCredit();

      const res = await confirm(transactionId);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: transactionId, status: "CONFIRMED", confirmable: false });
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("PAID");
      expect(invoice.paymentMethod).toBe("TRANSFER");
      expect(invoice.paidAt?.toISOString()).toBe(`${today}T00:00:00.000Z`);
      const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      expect(row.status).toBe("CONFIRMED");
      expect(row.invoiceId).toBe(invoiceId);
      expect(row.decidedAt).not.toBeNull();
      expect(row.decidedById).not.toBeNull();
    });

    it("une seconde validation du même crédit : 409 traduit, la facture reste payée une seule fois", async () => {
      const { invoiceId, transactionId } = await safeCredit();
      expect((await confirm(transactionId)).status).toBe(200);
      const paidAt = (await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).paidAt;

      const second = await confirm(transactionId);

      expect(second.status).toBe(409);
      const body = (await second.json()) as { message: string; i18nKey?: string };
      expect(body.message).toBe(frBanking.transactions.not_confirmable);
      expect(body.i18nKey).toBeUndefined();
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("PAID");
      expect(invoice.paidAt?.toISOString()).toBe(paidAt?.toISOString());
    });

    it("un jour de valeur futur est ramené à aujourd'hui : la facture est payée sans erreur de date", async () => {
      const { invoiceId, transactionId } = await safeCredit(shiftDay(today, 1));

      const res = await confirm(transactionId);

      expect(res.status).toBe(200);
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("PAID");
      expect(invoice.paidAt?.toISOString()).toBe(`${today}T00:00:00.000Z`);
    });

    it("une facture payée entre-temps par un autre chemin : 409, le crédit reste SUGGESTED", async () => {
      const { invoiceId, transactionId } = await safeCredit();
      const direct = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/mark-paid`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: ownerCookie },
        body: JSON.stringify({ method: "CHECK" }),
      });
      expect(direct.status).toBe(200);

      const res = await confirm(transactionId);

      expect(res.status).toBe(409);
      const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      expect(row.status).toBe("SUGGESTED");
    });

    it("un member réel ne peut pas valider : 403, rien n'est payé", async () => {
      const { invoiceId, transactionId } = await safeCredit();

      expect((await confirm(transactionId, memberCookie)).status).toBe(403);

      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("ISSUED");
    });

    it("un anonyme ne peut pas valider : 401", async () => {
      const { transactionId } = await safeCredit();

      expect((await confirm(transactionId, null)).status).toBe(401);
    });

    it("un owner d'une autre org reçoit 404 sur ce crédit (IDOR), sans modification", async () => {
      const { invoiceId, transactionId } = await safeCredit();

      const res = await confirm(transactionId, outsiderCookie);

      expect(res.status).toBe(404);
      expect(((await res.json()) as { message: string }).message).toBe(frBanking.transactions.not_found);
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("ISSUED");
    });

    it("un identifiant qui n'est pas un UUID : 404", async () => {
      expect((await confirm("pas-un-uuid")).status).toBe(404);
    });

    it("un champ hors DTO est retiré par la validation : le statut et l'org ne viennent jamais du client (T-05-07)", async () => {
      const { invoiceId, transactionId } = await safeCredit();

      const res = await confirm(transactionId, ownerCookie, { status: "IGNORED", orgId: "autre-org", matchKind: "REVIEW" });

      expect(res.status).toBe(200);
      const row = await app.basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: transactionId } });
      expect(row).toMatchObject({ status: "CONFIRMED", orgId, matchKind: "SAFE", invoiceId });
    });

    it("une facture choisie qui n'est pas la suggestion est refusée : 409, rien n'est payé", async () => {
      const { invoiceId, transactionId } = await safeCredit();
      const other = await issuedInvoice();

      const res = await confirm(transactionId, ownerCookie, { invoiceId: other.id });

      expect(res.status).toBe(409);
      expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
      expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("ISSUED");
    });

    it("un invoiceId qui n'est pas un UUID : 400", async () => {
      const { transactionId } = await safeCredit();

      expect((await confirm(transactionId, ownerCookie, { invoiceId: "pas-un-uuid" })).status).toBe(400);
    });
  });
});
