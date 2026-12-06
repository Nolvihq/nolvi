import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, seedRefundRow, StripeStub, type OrgCtx, type Seeded } from "../test-helpers/refund-fixtures";
import { BLOCKED_RECHECK_MS } from "./refund-backoff";
import type { RefundDispatchJob as RefundDispatchJobType } from "./refund-dispatch.job";

// e2e RFD-03 (v1.4 phase 2, 02-07) : aucun remboursement ne part pendant un litige ouvert ou perdu, ni tant qu'un débit
// SEPA n'est pas réglé ; la ligne reprend d'elle-même quand la cause disparaît. Postgres RÉEL, doublure Stripe programmable
// (litiges, statut du PaymentIntent, réponse d'annulation). Chaque cas bloqué vérifie zéro appel refunds.create.

const { errors } = Stripe;

describe("e2e RFD-03 : pré-vol d'un remboursement, litiges et débit non réglé (real Postgres)", () => {
  const stripe = new StripeStub();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let main: OrgCtx;
  let RefundDispatchJob: new (...args: never[]) => RefundDispatchJobType;

  // Ligne QUEUED neuve, due maintenant, jamais tentée : le test pilote ensuite lui-même les passages du cron.
  const seedDue = (): Promise<Seeded> =>
    seedRefundRow(app, main, { status: "QUEUED", stripeRefundId: null, submitStartedAt: null, nextAttemptAt: new Date(Date.now() - 1000) });
  const runJob = () => app._nestApp.get(RefundDispatchJob).run();
  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const makeDue = (refundId: string) =>
    app.basePrisma.refund.update({ where: { id: refundId }, data: { nextAttemptAt: new Date(Date.now() - 1000), lockedUntil: null } });
  const kindsOf = async (refundId: string) =>
    (await app.basePrisma.refundEvent.findMany({ where: { refundId }, orderBy: { occurredAt: "asc" } })).map((e) => e.kind);
  const setPaymentPending = (paymentId: string) => app.basePrisma.payment.update({ where: { id: paymentId }, data: { status: "PENDING" } });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    ({ RefundDispatchJob } = await import("./refund-dispatch.job"));
    main = await bootRefundOrg(app, "blocking");
  });

  beforeEach(() => {
    stripe.reset();
    stripe.createEnabled = true;
  });
  afterEach(() => stripe.reset());

  afterAll(async () => {
    await app?.stop();
  });

  it("RFD-03 / D-16 : un litige needs_response met la ligne BLOCKED DISPUTE_OPEN, aucun remboursement n'est envoyé", async () => {
    const seeded = await seedDue();
    stripe.disputes.set(seeded.paymentIntentId, [{ id: "dp_1", status: "needs_response" }]);

    await runJob();

    const row = await reload(seeded.refundId);
    expect(stripe.createCalls).toHaveLength(0);
    expect(row).toMatchObject({ status: "BLOCKED", blockReason: "DISPUTE_OPEN", lockedUntil: null, stripeRefundId: null });
    expect(row.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(BLOCKED_RECHECK_MS - 60_000);
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "BLOCKED"]);
  });

  it("RFD-03 / D-16 : un nouveau contrôle qui trouve le même blocage ne journalise pas un second BLOCKED", async () => {
    const seeded = await seedDue();
    stripe.disputes.set(seeded.paymentIntentId, [{ id: "dp_1", status: "under_review" }]);
    await runJob();
    const first = await reload(seeded.refundId);
    await makeDue(seeded.refundId);

    await runJob();

    const second = await reload(seeded.refundId);
    expect(stripe.createCalls).toHaveLength(0);
    expect(second).toMatchObject({ status: "BLOCKED", blockReason: "DISPUTE_OPEN" });
    expect(second.lastCheckedAt!.getTime()).toBeGreaterThan(first.lastCheckedAt!.getTime());
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "BLOCKED"]);
  });

  it("RFD-03 / D-16 : un débit SEPA en cours bloque PAYMENT_UNSETTLED, puis réglé il part (BLOCKED, RESUMED, SUBMITTED, SUCCEEDED, canal SEPA_DEBIT)", async () => {
    const seeded = await seedDue();
    stripe.intentStatus.set(seeded.paymentIntentId, "processing");

    await runJob();

    expect(stripe.createCalls).toHaveLength(0);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" });

    stripe.intentStatus.set(seeded.paymentIntentId, "succeeded");
    stripe.chargeType.set(seeded.paymentIntentId, "sepa_debit");
    await makeDue(seeded.refundId);
    await runJob();

    expect(stripe.createCalls).toHaveLength(1);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED", blockReason: null, channel: "SEPA_DEBIT" });
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "BLOCKED", "RESUMED", "SUBMITTED", "SUCCEEDED"]);
  });

  it("RFD-03 / vide : sans litige et PaymentIntent encaissé par carte, le remboursement part au premier passage, canal CARD", async () => {
    const seeded = await seedDue();

    await runJob();

    expect(stripe.createCalls).toHaveLength(1);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED", channel: "CARD" });
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "SUBMITTED", "SUCCEEDED"]);
  });

  it("D-17 / A-05 : un litige perdu met la ligne BLOCKED DISPUTE_LOST sans échéance, jamais réclamée de nouveau", async () => {
    const seeded = await seedDue();
    stripe.disputes.set(seeded.paymentIntentId, [{ id: "dp_lost", status: "lost" }]);

    await runJob();

    expect(await reload(seeded.refundId)).toMatchObject({ status: "BLOCKED", blockReason: "DISPUTE_LOST", nextAttemptAt: null });
    const listCalls = stripe.disputeListCalls.length;

    await runJob();
    await runJob();

    expect(stripe.createCalls).toHaveLength(0);
    expect(stripe.disputeListCalls).toHaveLength(listCalls);
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "BLOCKED"]);
  });

  it.each(["warning_needs_response", "warning_under_review", "warning_closed", "won", "prevented"])(
    "C3 : un litige %s ne bloque pas, le remboursement part et la ligne finit SUCCEEDED",
    async (status) => {
      const seeded = await seedDue();
      stripe.disputes.set(seeded.paymentIntentId, [{ id: "dp_other", status }]);

      await runJob();

      expect(stripe.createCalls).toHaveLength(1);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
    },
  );

  it("edge : un PaymentIntent redevenu payable est annulé, la ligne passe NOT_REQUIRED (STRIPE_CANCELED) et le paiement FAILED", async () => {
    const seeded = await seedDue();
    await setPaymentPending(seeded.paymentId);
    stripe.intentStatus.set(seeded.paymentIntentId, "requires_payment_method");

    await runJob();

    expect(stripe.createCalls).toHaveLength(0);
    expect(stripe.cancelCalls).toEqual([seeded.paymentIntentId]);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "NOT_REQUIRED", nextAttemptAt: null });
    expect((await app.basePrisma.payment.findUniqueOrThrow({ where: { id: seeded.paymentId } })).status).toBe("FAILED");
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "STRIPE_CANCELED"]);
  });

  it("edge : si Stripe répond requires_payment_method à l'annulation, la ligne reste BLOCKED PAYMENT_UNSETTLED et le paiement PENDING", async () => {
    const seeded = await seedDue();
    await setPaymentPending(seeded.paymentId);
    stripe.intentStatus.set(seeded.paymentIntentId, "requires_payment_method");
    stripe.cancelAnswer.set(seeded.paymentIntentId, "requires_payment_method");

    await runJob();

    expect(stripe.createCalls).toHaveLength(0);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "BLOCKED", blockReason: "PAYMENT_UNSETTLED" });
    expect((await app.basePrisma.payment.findUniqueOrThrow({ where: { id: seeded.paymentId } })).status).toBe("PENDING");
  });

  it("edge : un PaymentIntent déjà annulé chez Stripe passe la ligne NOT_REQUIRED sans rien envoyer", async () => {
    const seeded = await seedDue();
    stripe.intentStatus.set(seeded.paymentIntentId, "canceled");

    await runJob();

    expect(stripe.createCalls).toHaveLength(0);
    expect(stripe.cancelCalls).toHaveLength(0);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "NOT_REQUIRED" });
    expect(await kindsOf(seeded.refundId)).toEqual(["CREATED", "NOT_REQUIRED"]);
  });

  it("edge Stripe injoignable : l'erreur du pré-vol n'envoie rien, la ligne reste QUEUED et repasse plus tard", async () => {
    const seeded = await seedDue();
    stripe.intentError.set(seeded.paymentIntentId, new errors.StripeConnectionError({ message: "socket hang up", type: "api_error" }));

    await runJob();

    const row = await reload(seeded.refundId);
    expect(stripe.createCalls).toHaveLength(0);
    expect(row).toMatchObject({ status: "QUEUED", lockedUntil: null, attempts: 0, submitStartedAt: null });
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
  });
});
