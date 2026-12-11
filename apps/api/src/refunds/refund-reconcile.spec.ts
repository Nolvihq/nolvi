import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, newStripeRefundId, seedRefundRow, StripeStub, type OrgCtx, type RowPatch } from "../test-helpers/refund-fixtures";
import { LATE_FAILURE_WINDOW_MS, PENDING_RECHECK_MS, SUCCEEDED_RECHECK_MS } from "./refund-backoff";
import type { RefundReconcileJob as RefundReconcileJobType } from "./refund-reconcile.job";

// e2e RFD-02 / D-15 (v1.4 phase 2, 02-05) : le relevé de dix minutes rattrape les remboursements en cours et les échecs
// bancaires tardifs, sur Postgres RÉEL, sans webhook. Il ne balaie que les lignes Refund (D-04). La doublure Stripe est
// programmable ; les appels de relecture sont comptés par identifiant, car la base est partagée entre les cas.

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

describe("e2e RFD-02 : le relevé des remboursements suit Stripe sans webhook (real Postgres)", () => {
  const stripe = new StripeStub();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let ctx: OrgCtx;
  let RefundReconcileJob: new (...args: never[]) => RefundReconcileJobType;

  const seedRefund = (patch: RowPatch) => seedRefundRow(app, ctx, patch);
  const run = () => app._nestApp.get(RefundReconcileJob).run();
  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const ago = (ms: number) => new Date(Date.now() - ms);

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    ({ RefundReconcileJob } = await import("./refund-reconcile.job"));
    ctx = await bootRefundOrg(app, "reconcile");
  });

  // Les lignes des cas précédents sont marquées vérifiées à l'instant : seules celles du cas courant sont dues.
  beforeEach(async () => {
    stripe.reset();
    await app.basePrisma.refund.updateMany({ data: { lastCheckedAt: new Date() } });
  });
  afterEach(() => stripe.reset());

  afterAll(async () => {
    await app?.stop();
  });

  it("D-15 : un remboursement PENDING vérifié il y a 11 minutes est relu et passe SUCCEEDED", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund({ status: "PENDING", stripeRefundId, lastCheckedAt: ago(PENDING_RECHECK_MS + MINUTE_MS) });
    stripe.willReturn({ id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });

    await run();

    expect(stripe.retrieveCalls).toContain(stripeRefundId);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED", failureCode: null });
  });

  it("C1 : un remboursement SUCCEEDED d'il y a 10 jours, vérifié il y a 7 heures, relu failed passe FAILED LATE_FAILURE", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund({
      status: "SUCCEEDED",
      stripeRefundId,
      succeededAt: ago(10 * DAY_MS),
      lastCheckedAt: ago(SUCCEEDED_RECHECK_MS + HOUR_MS),
    });
    stripe.willReturn({ id: stripeRefundId, status: "failed", failure_reason: "unknown", payment_intent: seeded.paymentIntentId });

    await run();

    expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "LATE_FAILURE" });
  });

  it("C1 : un remboursement SUCCEEDED de plus de 45 jours n'est plus relu", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund({
      status: "SUCCEEDED",
      stripeRefundId,
      succeededAt: ago(LATE_FAILURE_WINDOW_MS + 5 * DAY_MS),
      lastCheckedAt: ago(30 * DAY_MS),
    });
    stripe.willReturn({ id: stripeRefundId, status: "failed", payment_intent: seeded.paymentIntentId });

    await run();

    expect(stripe.retrieveCalls).not.toContain(stripeRefundId);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
  });

  it("D-15 : un remboursement SUCCEEDED vérifié il y a une heure n'est pas relu", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund({ status: "SUCCEEDED", stripeRefundId, succeededAt: ago(2 * DAY_MS), lastCheckedAt: ago(HOUR_MS) });
    stripe.willReturn({ id: stripeRefundId, status: "failed", payment_intent: seeded.paymentIntentId });

    await run();

    expect(stripe.retrieveCalls).not.toContain(stripeRefundId);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
  });

  it("D-04 : un avoir sans ligne Refund (antérieur à la phase) n'en reçoit jamais une et n'est jamais relu", async () => {
    // Un avoir émis pour une facture payée Stripe, dont la ligne est ensuite supprimée : il reste un avoir sans Refund.
    const withRow = await seedRefund({ status: "PENDING", stripeRefundId: newStripeRefundId() });
    await app.basePrisma.refund.delete({ where: { id: withRow.refundId } });
    const refundsBefore = await app.basePrisma.refund.count();

    await run();

    const creditNote = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: withRow.creditNoteId } });
    expect(creditNote.id).toBe(withRow.creditNoteId);
    expect(await app.basePrisma.refund.count({ where: { creditNoteId: withRow.creditNoteId } })).toBe(0);
    expect(await app.basePrisma.refund.count()).toBe(refundsBefore);
    expect(stripe.retrieveCalls).toEqual([]);
  });

  it("T-02-19 : une relecture qui échoue sur une ligne n'empêche pas les autres, et run() ne lève pas", async () => {
    const brokenId = newStripeRefundId();
    const healthyId = newStripeRefundId();
    // La ligne en panne est la plus ancienne : elle passe en premier.
    const broken = await seedRefund({ status: "PENDING", stripeRefundId: brokenId, lastCheckedAt: ago(3 * HOUR_MS) });
    const healthy = await seedRefund({ status: "PENDING", stripeRefundId: healthyId, lastCheckedAt: ago(HOUR_MS) });
    stripe.willThrow(brokenId, new Error("stripe injoignable"));
    stripe.willReturn({ id: healthyId, status: "succeeded", payment_intent: healthy.paymentIntentId });

    await expect(run()).resolves.toBeUndefined();

    expect(await reload(broken.refundId)).toMatchObject({ status: "PENDING" });
    expect(await reload(healthy.refundId)).toMatchObject({ status: "SUCCEEDED" });
  });

  describe("CR-01 / IN-04 : une ligne FAILED REQUIRES_ACTION est relue, aucune autre ligne FAILED ne l'est", () => {
    // RowPatch ne couvre pas failureCode : il se pose après la ligne.
    async function seedFailed(failureCode: string, lastCheckedAt: Date) {
      const stripeRefundId = newStripeRefundId();
      const seeded = await seedRefund({ status: "FAILED", stripeRefundId, lastCheckedAt });
      await app.basePrisma.refund.update({ where: { id: seeded.refundId }, data: { failureCode: failureCode as never } });
      return { ...seeded, stripeRefundId };
    }

    it("vérifiée il y a plus de 10 minutes, relue failed (declined) : FAILED BANK_DECLINED", async () => {
      const seeded = await seedFailed("REQUIRES_ACTION", ago(PENDING_RECHECK_MS + MINUTE_MS));
      stripe.willReturn({ id: seeded.stripeRefundId, status: "failed", failure_reason: "declined", payment_intent: seeded.paymentIntentId });

      await run();

      expect(stripe.retrieveCalls).toContain(seeded.stripeRefundId);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "BANK_DECLINED" });
    });

    it("relue succeeded (le client a agi) : SUCCEEDED, sans code d'échec", async () => {
      const seeded = await seedFailed("REQUIRES_ACTION", ago(PENDING_RECHECK_MS + MINUTE_MS));
      stripe.willReturn({ id: seeded.stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });

      await run();

      expect(stripe.retrieveCalls).toContain(seeded.stripeRefundId);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED", failureCode: null });
    });

    it("vérifiée il y a une minute : pas relue", async () => {
      const seeded = await seedFailed("REQUIRES_ACTION", ago(MINUTE_MS));
      stripe.willReturn({ id: seeded.stripeRefundId, status: "failed", failure_reason: "declined", payment_intent: seeded.paymentIntentId });

      await run();

      expect(stripe.retrieveCalls).not.toContain(seeded.stripeRefundId);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "REQUIRES_ACTION" });
    });

    it("une ligne FAILED BANK_DECLINED avec un remboursement Stripe, même ancienne, n'est jamais relue", async () => {
      const seeded = await seedFailed("BANK_DECLINED", ago(3 * HOUR_MS));
      stripe.willReturn({ id: seeded.stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });

      await run();

      expect(stripe.retrieveCalls).not.toContain(seeded.stripeRefundId);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "BANK_DECLINED" });
    });
  });

  it("D-15 : une transition refusée est tout de même marquée vérifiée, la ligne n'est pas relue à chaque passage", async () => {
    // SUCCEEDED relu canceled sur un PaymentIntent annulé donnerait NOT_REQUIRED, que la table refuse depuis SUCCEEDED.
    const stripeRefundId = newStripeRefundId();
    const staleCheck = ago(SUCCEEDED_RECHECK_MS + HOUR_MS);
    const seeded = await seedRefund({ status: "SUCCEEDED", stripeRefundId, succeededAt: ago(2 * DAY_MS), lastCheckedAt: staleCheck });
    stripe.intentStatus.set(seeded.paymentIntentId, "canceled");
    stripe.willReturn({ id: stripeRefundId, status: "canceled", payment_intent: seeded.paymentIntentId });

    await run();
    await run();

    expect(stripe.retrieveCalls.filter((id) => id === stripeRefundId)).toHaveLength(1);
    const row = await reload(seeded.refundId);
    expect(row.status).toBe("SUCCEEDED");
    expect(row.lastCheckedAt?.getTime()).toBeGreaterThan(staleCheck.getTime());
  });
});
