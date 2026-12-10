import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BankImportResultDto, BankTransactionListDto } from "@nolvi/shared";
import { parisToday } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup } from "../test-helpers/time-fixtures";

// e2e BANK-03 (jonction SAFE) : un crédit certain (numéro de facture dans le libellé, montant au centime, facture
// émise unique) est enregistré SUGGESTED / SAFE à l'import, sans rien payer. Postgres RÉEL, aucun mock.
// Le stub Stripe est passé à bootTestApp pour que la validation (BANK-04) étende ce même fichier.

const CREATE_ORG = "/api/auth/organization/create";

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

// YYYY-MM-DD -> DD/MM/YYYY (format français des exports de banque).
function frenchDate(day: string): string {
  const [year, month, dayOfMonth] = day.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

describe("e2e BANK-03 : correspondance sûre pré-cochée à l'import (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ownerCookie: string;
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
    // Un membre réel pour la suite (BANK-04) : le fichier est étendu par la tâche suivante.
    const member = await signup(app, "bs-member");
    await addMember(app, ownerCookie, orgId, member.userId, "member");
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

    it("un crédit de même montant sans numéro de facture dans le libellé reste UNMATCHED", async () => {
      await issuedInvoice();

      const body = await importCsv([`${frenchDate(today)};VIREMENT SANS REFERENCE;120,00`]);

      expect(body).toMatchObject({ created: 1, safe: 0, review: 0, unmatched: 1 });
      const listed = await listTransactions();
      const item = listed.items.find((candidate) => candidate.label === "VIREMENT SANS REFERENCE");
      expect(item).toMatchObject({ status: "UNMATCHED", matchKind: null, invoice: null, confirmable: false });
    });

    it("un crédit dont le montant diffère de 16 centimes n'est pas pré-coché", async () => {
      const invoice = await issuedInvoice();

      const body = await importCsv([`${frenchDate(today)};VIR ${invoice.invoiceNumber} ECART;119,84`]);

      expect(body).toMatchObject({ created: 1, safe: 0, unmatched: 1 });
    });
  });
});
