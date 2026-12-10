import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, nextSeq, seedRefundRow, StripeStub, TTC_CENTS, type OrgCtx } from "../test-helpers/refund-fixtures";
import type { RefundDispatchJob as RefundDispatchJobType } from "../refunds/refund-dispatch.job";

// e2e RFD-03 / RFD-01 (v1.4 phase 2, 02-07), entrées B et C du remboursement sur Postgres RÉEL.
//  - Entrée B : un avoir est émis sur une facture dont un paiement Stripe est encore PENDING et ne s'annule pas
//    (prélèvement en cours) : une ligne BLOCKED PAYMENT_UNSETTLED est créée après le commit, jamais dans la transaction.
//  - Entrée C : un payment_intent.succeeded arrive APRÈS l'avoir : l'argent encaissé est remboursé au lieu d'être journalisé.
// La doublure Stripe est programmable (statut du PaymentIntent, réponse d'annulation, création de remboursement).

const WEBHOOK_SECRET = "whsec_test_secret_invoice_pay_refund";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};

describe("e2e RFD-03 : entrées B et C du remboursement (real Postgres)", () => {
  const stripe = new StripeStub();
  const signer = new Stripe("sk_test_not_for_prod");
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let main: OrgCtx;
  let RefundDispatchJob: new (...args: never[]) => RefundDispatchJobType;

  const postJson = (path: string, ctx: OrgCtx, body?: unknown) =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ctx.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function issueInvoice(): Promise<string> {
    const draft = await postJson("/api/invoices", main, { ...DRAFT_BODY, clientOrgId: main.clientId });
    expect(draft.status).toBe(201);
    const { id } = (await draft.json()) as { id: string };
    expect((await postJson(`/api/invoices/${id}/issue`, main)).status).toBe(201);
    return id;
  }

  // Paiement Stripe PENDING rattaché à la facture ; le PaymentIntent répond `intent` au pré-vol (absent : processing).
  async function seedPending(invoiceId: string, intent = "processing") {
    const stripePaymentIntentId = `pi_late_${Date.now()}_${nextSeq()}`;
    const payment = await app.basePrisma.payment.create({
      data: { orgId: main.orgId, invoiceId, kind: "INVOICE", status: "PENDING", amountCents: TTC_CENTS, stripePaymentIntentId },
    });
    stripe.intentStatus.set(stripePaymentIntentId, intent);
    return payment;
  }

  const creditNoteOf = async (invoiceId: string) => {
    const res = await postJson(`/api/invoices/${invoiceId}/credit-note`, main);
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; status: string };
  };
  const refundOf = (creditNoteId: string) => app.basePrisma.refund.findUnique({ where: { creditNoteId } });
  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const paymentStatus = async (id: string) => (await app.basePrisma.payment.findUniqueOrThrow({ where: { id } })).status;
  const kindsOf = async (refundId: string) =>
    (await app.basePrisma.refundEvent.findMany({ where: { refundId }, orderBy: { occurredAt: "asc" } })).map((e) => e.kind);
  const runJob = () => app._nestApp.get(RefundDispatchJob).run();

  function sendSucceeded(paymentIntentId: string): Promise<Response> {
    const payload = JSON.stringify({
      id: `evt_late_${Date.now()}_${nextSeq()}`,
      type: "payment_intent.succeeded",
      data: { object: { id: paymentIntentId, object: "payment_intent", status: "succeeded", metadata: { orgId: main.orgId } } },
    });
    const header = signer.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    ({ RefundDispatchJob } = await import("../refunds/refund-dispatch.job"));
    main = await bootRefundOrg(app, "late");
  });

  beforeEach(() => {
    stripe.reset();
    stripe.createEnabled = true;
  });
  afterEach(() => {
    stripe.reset();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.stop();
  });

  describe("entrée B : paiement en attente impossible à annuler à l'émission de l'avoir", () => {
    it("un paiement PENDING dont l'annulation répond processing crée une ligne BLOCKED PAYMENT_UNSETTLED, l'avoir reste émis", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId);
      stripe.cancelAnswer.set(payment.stripePaymentIntentId, "processing");

      const creditNote = await creditNoteOf(invoiceId);

      expect(creditNote.status).toBe("ISSUED");
      const row = await refundOf(creditNote.id);
      expect(row).toMatchObject({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED", paymentId: payment.id, amountCents: TTC_CENTS });
      expect(stripe.createCalls).toHaveLength(0);
      expect(await paymentStatus(payment.id)).toBe("PENDING");
    });

    it("un paiement PENDING dont l'annulation répond canceled ne crée aucune ligne et passe FAILED (comportement inchangé)", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId, "requires_payment_method");

      const creditNote = await creditNoteOf(invoiceId);

      expect(await refundOf(creditNote.id)).toBeNull();
      expect(await paymentStatus(payment.id)).toBe("FAILED");
    });

    it("deux paiements PENDING impossibles à annuler créent une seule ligne MANUAL_REQUIRED MULTIPLE_PAYMENTS", async () => {
      const invoiceId = await issueInvoice();
      const first = await seedPending(invoiceId);
      const second = await seedPending(invoiceId);
      stripe.cancelAnswer.set(first.stripePaymentIntentId, "processing");
      stripe.cancelAnswer.set(second.stripePaymentIntentId, "processing");

      const creditNote = await creditNoteOf(invoiceId);

      const row = await refundOf(creditNote.id);
      expect(row).toMatchObject({ status: "MANUAL_REQUIRED", failureCode: "MULTIPLE_PAYMENTS", paymentId: null, amountCents: TTC_CENTS });
      expect(stripe.createCalls).toHaveLength(0);
    });

    it("C2 : si la ligne ne peut pas s'écrire, l'avoir est tout de même émis (la requête ne lève pas)", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId);
      stripe.cancelAnswer.set(payment.stripePaymentIntentId, "processing");
      const { RefundRowsWriter } = await import("../refunds/refund-rows.writer");
      const writer = app._nestApp.get(RefundRowsWriter);
      vi.spyOn(writer, "insertIfAbsent").mockRejectedValue(new Error("base indisponible"));

      const res = await postJson(`/api/invoices/${invoiceId}/credit-note`, main);

      expect(res.status).toBe(201);
      expect(((await res.json()) as { status: string }).status).toBe("ISSUED");
    });
  });

  describe("entrée C : paiement capturé après l'avoir", () => {
    it("payment_intent.succeeded après un avoir sans ligne crée une ligne QUEUED pour ce paiement, la facture reste ISSUED", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId, "requires_payment_method");
      const creditNote = await creditNoteOf(invoiceId);
      expect(await refundOf(creditNote.id)).toBeNull();
      const infoSpy = vi.spyOn(Logger.prototype, "log");
      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      stripe.intentStatus.set(payment.stripePaymentIntentId, "succeeded");

      expect((await sendSucceeded(payment.stripePaymentIntentId)).status).toBe(200);

      const row = await refundOf(creditNote.id);
      expect(row).toMatchObject({ status: "QUEUED", paymentId: payment.id, amountCents: TTC_CENTS });
      expect(row!.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
      expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
      expect(infoSpy.mock.calls.map((c) => String(c[0])).join(" | ")).toContain("remboursement automatique programmé");
      expect(warnSpy.mock.calls.map((c) => String(c[0])).join(" | ")).not.toContain("remboursement manuel requis");

      await runJob();
      expect(stripe.createCalls).toHaveLength(1);
      expect(await reload(row!.id)).toMatchObject({ status: "SUCCEEDED" });
    });

    it("payment_intent.succeeded sur une ligne BLOCKED PAYMENT_UNSETTLED la rend échue, le passage suivant envoie le remboursement", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId);
      stripe.cancelAnswer.set(payment.stripePaymentIntentId, "processing");
      const creditNote = await creditNoteOf(invoiceId);
      const blocked = await refundOf(creditNote.id);
      expect(blocked).toMatchObject({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" });
      expect(blocked!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 60_000);
      stripe.intentStatus.set(payment.stripePaymentIntentId, "succeeded");

      expect((await sendSucceeded(payment.stripePaymentIntentId)).status).toBe(200);

      expect((await reload(blocked!.id)).nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
      expect(stripe.createCalls).toHaveLength(0);
      await runJob();
      expect(stripe.createCalls).toHaveLength(1);
      expect(await reload(blocked!.id)).toMatchObject({ status: "SUCCEEDED", blockReason: null });
      expect(await kindsOf(blocked!.id)).toEqual(["CREATED", "RESUMED", "SUBMITTED", "SUCCEEDED"]);
    });

    it("payment_intent.succeeded sur une ligne NOT_REQUIRED sans remboursement Stripe la remet en QUEUED avec ce paiement (RESUMED)", async () => {
      const seeded = await seedRefundRow(app, main, { status: "NOT_REQUIRED", stripeRefundId: null, submitStartedAt: null });
      // La ligne close à tort : ni paiement ni montant utile, elle doit les retrouver du paiement encaissé.
      await app.basePrisma.refund.update({ where: { id: seeded.refundId }, data: { paymentId: null, amountCents: 1 } });

      expect((await sendSucceeded(seeded.paymentIntentId)).status).toBe(200);

      const row = await reload(seeded.refundId);
      expect(row).toMatchObject({ status: "QUEUED", paymentId: seeded.paymentId, amountCents: TTC_CENTS, blockReason: null });
      expect(row.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now());
      expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "RESUMED"]);
    });

    it("une ligne déjà envoyée (SUCCEEDED) n'est pas touchée par un payment_intent.succeeded rejoué", async () => {
      const seeded = await seedRefundRow(app, main, { status: "SUCCEEDED", stripeRefundId: `re_late_${nextSeq()}` });

      expect((await sendSucceeded(seeded.paymentIntentId)).status).toBe(200);

      expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
      expect(await kindsOf(seeded.refundId)).toEqual(["CREATED"]);
    });

    it("v1.2 D-21 : une carte payée sur une facture déjà payée à la main garde son avertissement, sans ligne de remboursement", async () => {
      const invoiceId = await issueInvoice();
      const payment = await seedPending(invoiceId, "requires_payment_method");
      expect((await postJson(`/api/invoices/${invoiceId}/mark-paid`, main, { method: "TRANSFER" })).status).toBe(200);
      const warnSpy = vi.spyOn(Logger.prototype, "warn");
      stripe.intentStatus.set(payment.stripePaymentIntentId, "succeeded");

      expect((await sendSucceeded(payment.stripePaymentIntentId)).status).toBe(200);

      expect(warnSpy.mock.calls.map((c) => String(c[0])).join(" | ")).toContain("déjà payée manuellement : remboursement à vérifier");
      expect(await app.basePrisma.refund.count({ where: { invoiceId } })).toBe(0);
    });
  });
});
