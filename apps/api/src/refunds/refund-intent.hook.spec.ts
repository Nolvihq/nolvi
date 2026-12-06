import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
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
  async function seedPaidPayment(invoiceId: string, paidAt: Date = new Date(), amountCents: number = TTC_CENTS) {
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents,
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
    // Depuis 02-04 l'envoi en ligne ajoute SUBMITTED puis SUCCEEDED : seul l'événement CREATED décrit l'intention écrite.
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id, kind: "CREATED" } });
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

  // Acompte : le Payment de l'acompte n'a pas d'invoiceId, la facture d'acompte le référence par depositPaymentId (jamais
  // copié sur l'avoir, C7c). Amorçage direct : un document par paiement (index unique), PAID comme après émission.
  async function seedDepositPayment(invoiceId: string, amountCents: number = TTC_CENTS) {
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        kind: "DEPOSIT",
        status: "PAID",
        amountCents,
        paidAt: new Date(),
        stripePaymentIntentId: `pi_refund_hook_dep_${Date.now()}_${++piSeq}`,
      },
    });
    await app.basePrisma.invoice.update({
      where: { id: invoiceId },
      data: { depositPaymentId: payment.id, status: "PAID", paidAt: new Date() },
    });
    return payment;
  }

  it("D-07 : avoir sur une facture d'acompte, la ligne vise le Payment de l'acompte retrouvé par depositPaymentId", async () => {
    const invoiceId = await issueInvoice();
    const deposit = await seedDepositPayment(invoiceId, 9000);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceId, paymentId: deposit.id, amountCents: 9000 });
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id, kind: "CREATED" } });
    expect(events.map((e) => [e.kind, e.code])).toEqual([["CREATED", "QUEUED"]]);
  });

  it("D-06 : avoir sur une facture finale, seul son Payment net est remboursé, l'acompte déjà reçu n'a aucune ligne", async () => {
    const depositInvoiceId = await issueInvoice();
    const deposit = await seedDepositPayment(depositInvoiceId);
    const finalId = await issueInvoice();
    const net = await seedPaidPayment(finalId, new Date(), 7000);

    const res = await postCreditNote(finalId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    // D-08 : le montant est celui du Payment, pas celui de l'avoir (12000).
    expect(rows[0]).toMatchObject({ invoiceId: finalId, paymentId: net.id, amountCents: 7000 });
    expect(await app.basePrisma.refund.count({ where: { orgId, paymentId: deposit.id } })).toBe(0);
  });

  it("D-09 : facture marquée payée hors Stripe, une ligne MANUAL_REQUIRED sans paiement au montant de l'avoir", async () => {
    const invoiceId = await issueInvoice();
    const paid = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/mark-paid`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ method: "TRANSFER" }),
    });
    expect(paid.status).toBe(200);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceId, paymentId: null, amountCents: TTC_CENTS, failureCode: null });
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id } });
    expect(events.map((e) => [e.kind, e.code])).toEqual([["CREATED", "MANUAL_REQUIRED"]]);
  });

  it("D-06 / A5 : deux paiements PAID donnent MANUAL_REQUIRED MULTIPLE_PAYMENTS et un avertissement sans montant", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId, new Date(), 5000);
    await seedPaidPayment(invoiceId, new Date(), 7000);
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paymentId: null, amountCents: TTC_CENTS, failureCode: "MULTIPLE_PAYMENTS" });
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id } });
    expect(events.map((e) => e.code)).toEqual(["MANUAL_REQUIRED"]);
    const logged = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(invoiceId));
    expect(logged).toHaveLength(1);
    // Aucun montant dans le journal (l'uuid de la facture contient des chiffres : on cherche les montants en centimes).
    const withoutId = logged[0].replace(invoiceId, "");
    for (const cents of ["5000", "7000", String(TTC_CENTS)]) expect(withoutId).not.toContain(cents);
  });

  it("A5 : un paiement encaissé il y a plus de 170 jours donne MANUAL_REQUIRED REFUND_WINDOW au montant du paiement", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId, new Date(Date.now() - 171 * 86_400_000), 12000);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ paymentId: null, amountCents: 12000, failureCode: "REFUND_WINDOW" });
  });

  it("avoir net nul : aucune ligne Refund même avec un paiement PAID", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    // Totaux figés à zéro (facture finale entièrement couverte par ses acomptes) : l'avoir nie ce snapshot.
    await app.basePrisma.invoice.update({
      where: { id: invoiceId },
      data: {
        vatSnapshot: { ht: "0.00", tva: [{ rate: 20, amount: "0.00", base: "0.00" }], ttc: "0.00", regime: "NORMAL", legalMention: null },
      },
    });

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    expect(await refundsOf(creditNote.id)).toHaveLength(0);
  });

  it("facture ISSUED sans paiement PAID : aucune ligne Refund et aucun refus à l'émission de l'avoir (C2)", async () => {
    const invoiceId = await issueInvoice();

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    expect(await refundsOf(creditNote.id)).toHaveLength(0);
    expect(await app.basePrisma.refund.count({ where: { orgId, invoiceId } })).toBe(0);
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
