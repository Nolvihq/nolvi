import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";
import { RefundRowsWriter } from "./refund-rows.writer";

// e2e RFD-01 / RFD-05 (v1.4 phase 2) : le crochet d'avoir écrit l'intention de remboursement DANS la transaction de
// l'avoir, sur Postgres RÉEL. Aucun appel Stripe : le crochet ne sort jamais de la base (C2).
// Les assertions portent sur l'événement CREATED (son code) et les champs de la ligne, jamais sur son statut vivant :
// à partir de 02-04 l'envoi en ligne fait avancer une ligne QUEUED et ces cas doivent rester verts.
// Une promesse résolue ne prouve pas qu'un avoir existe (02-02, Postgres transforme le COMMIT d'une transaction avortée
// en ROLLBACK) : chaque cas relit l'état de la base.

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

// Une ligne libre : HT 100, TVA 20 % -> TTC 120,00 soit 12000 centimes.
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const TTC_CENTS = 12000;

describe("e2e RFD-01 : un avoir sur facture payée Stripe écrit une ligne Refund dans sa transaction (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let clientId: string;
  let piSeq = 0;

  async function setupOrg(ck: string): Promise<string> {
    const slug = `refund-hook-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ name: "RefundHookOrg", slug }),
    });
    const org = (await created.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  // Facture libre ISSUED par l'API, retourne son id.
  async function issueInvoice(): Promise<string> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(draft.status).toBe(201);
    const { id } = (await draft.json()) as { id: string };
    const issued = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie } });
    expect(issued.status).toBe(201);
    return id;
  }

  // Paiement Stripe PAID rattaché à la facture, puis facture PAID (amorçage direct : le chemin webhook est prouvé ailleurs).
  async function seedPaidPayment(invoiceId: string, paidAt: Date = new Date()) {
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents: TTC_CENTS,
        paidAt,
        stripePaymentIntentId: `pi_refund_hook_${Date.now()}_${++piSeq}`,
      },
    });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt } });
    return payment;
  }

  const postCreditNote = (invoiceId: string) =>
    fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, { method: "POST", headers: { cookie } });

  const refundsOf = (creditNoteId: string) => app.basePrisma.refund.findMany({ where: { orgId, creditNoteId } });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    cookie = (await signup(app, "refund-hook")).cookie;
    orgId = await setupOrg(cookie);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("facture payée par un Payment Stripe : une ligne Refund (paymentId, montant encaissé) et un événement CREATED QUEUED", async () => {
    const invoiceId = await issueInvoice();
    const payment = await seedPaidPayment(invoiceId);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orgId,
      creditNoteId: creditNote.id,
      invoiceId,
      paymentId: payment.id,
      amountCents: TTC_CENTS,
    });
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "CREATED", code: "QUEUED" });
  });

  it("rejeu du POST avoir : 409 et la table Refund garde une seule ligne pour cet avoir", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    const first = await postCreditNote(invoiceId);
    const creditNote = (await first.json()) as { id: string };

    const second = await postCreditNote(invoiceId);

    expect(second.status).toBe(409);
    expect(await refundsOf(creditNote.id)).toHaveLength(1);
  });

  // Dernier cas du fichier : le spy remplace insertIfAbsent par un échec SQL sur CHAQUE appel (jamais mockImplementationOnce),
  // pour que l'assertion reste vraie quand 02-04 ajoutera une seconde chance après commit qui passe par la même méthode.
  it("RFD-05 : une erreur SQL dans le crochet est défaite au SAVEPOINT, l'avoir reste ISSUED sans ligne Refund", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    vi.spyOn(RefundRowsWriter.prototype, "insertIfAbsent").mockImplementation(async (tx) => {
      await tx.$queryRaw`SELECT 1 / 0`;
      return false;
    });

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNotes = await app.basePrisma.invoice.findMany({ where: { orgId, correctedInvoiceId: invoiceId } });
    expect(creditNotes).toHaveLength(1);
    expect(creditNotes[0].status).toBe("ISSUED");
    expect(creditNotes[0].invoiceNumber).toMatch(/^AV-/);
    expect(await refundsOf(creditNotes[0].id)).toHaveLength(0);
  });
});
