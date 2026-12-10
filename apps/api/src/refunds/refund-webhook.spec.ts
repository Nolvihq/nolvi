import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { bootRefundOrg, newStripeRefundId, nextSeq, seedRefundRow, StripeStub, type OrgCtx, type RowPatch } from "../test-helpers/refund-fixtures";

// e2e RFD-02 (v1.4 phase 2, 02-05) : le statut du remboursement suit Stripe par webhook signé, sur Postgres RÉEL.
// Le client Stripe est une doublure programmable : refunds.retrieve renvoie ce que le test a décidé (jamais ce que dit la
// charge utile de l'événement), ce qui prouve que le statut vient de la relecture et pas de l'événement. Les écarts
// d'état se vérifient en base. La signature HMAC est locale (generateTestHeaderString), aucun appel réseau.

const WEBHOOK_SECRET = "whsec_test_secret_refund_webhook";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

describe("e2e RFD-02 : le webhook de remboursement applique l'état relu chez Stripe (real Postgres)", () => {
  const stripe = new StripeStub();
  const signer = new Stripe("sk_test_not_for_prod");
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let main: OrgCtx;
  let other: OrgCtx;
  const seedRefund = (ctx: OrgCtx, patch: RowPatch) => seedRefundRow(app, ctx, patch);

  // Événement signé. La charge utile est volontairement trompeuse quand le test le demande : elle ne compte pas.
  function signed(args: { type: string; object: Record<string, unknown>; eventId?: string }) {
    const payload = JSON.stringify({
      id: args.eventId ?? `evt_hook_${Date.now()}_${nextSeq()}`,
      type: args.type,
      data: { object: { object: "refund", ...args.object } },
    });
    return { payload, header: signer.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }), eventId: (JSON.parse(payload) as { id: string }).id };
  }

  const post = (event: { payload: string; header: string }) =>
    fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": event.header },
      body: event.payload,
    });

  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const eventsOf = (refundId: string) =>
    app.basePrisma.refundEvent.findMany({ where: { refundId }, orderBy: { occurredAt: "asc" } });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    main = await bootRefundOrg(app, "main");
    other = await bootRefundOrg(app, "other");
  });

  beforeEach(() => stripe.reset());
  afterEach(() => stripe.reset());

  afterAll(async () => {
    await app?.stop();
  });

  it("RFD-02 : refund.updated dont la charge utile dit pending, relu succeeded, rend la ligne SUCCEEDED avec l'identifiant de l'événement", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "PENDING", stripeRefundId });
    stripe.willReturn({ id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });
    const event = signed({ type: "refund.updated", object: { id: stripeRefundId, status: "pending", payment_intent: seeded.paymentIntentId } });

    const res = await post(event);

    expect(res.status).toBe(200);
    expect(stripe.retrieveCalls).toEqual([stripeRefundId]);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED", failureCode: null });
    const events = await eventsOf(seeded.refundId);
    expect(events.filter((e) => e.kind === "SUCCEEDED")).toMatchObject([{ stripeEventId: event.eventId }]);
  });

  it("RFD-02 / C1 : refund.failed relu failed sur une ligne SUCCEEDED la passe FAILED LATE_FAILURE", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "SUCCEEDED", stripeRefundId });
    stripe.willReturn({ id: stripeRefundId, status: "failed", failure_reason: "unknown", payment_intent: seeded.paymentIntentId });
    const event = signed({ type: "refund.failed", object: { id: stripeRefundId, status: "failed", payment_intent: seeded.paymentIntentId } });

    const res = await post(event);

    expect(res.status).toBe(200);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "LATE_FAILURE", nextAttemptAt: null });
    const failed = (await eventsOf(seeded.refundId)).filter((e) => e.kind === "FAILED");
    expect(failed).toMatchObject([{ code: "LATE_FAILURE", stripeEventId: event.eventId }]);
  });

  it("edge ordre : un refund.updated périmé (charge utile pending) reçu après refund.failed laisse la ligne FAILED", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "PENDING", stripeRefundId });
    // Stripe répond failed aux deux relectures : l'ordre d'arrivée ne change rien.
    stripe.willReturn({ id: stripeRefundId, status: "failed", failure_reason: "declined", payment_intent: seeded.paymentIntentId });

    const failed = await post(signed({ type: "refund.failed", object: { id: stripeRefundId, status: "failed", payment_intent: seeded.paymentIntentId } }));
    const stale = await post(signed({ type: "refund.updated", object: { id: stripeRefundId, status: "pending", payment_intent: seeded.paymentIntentId } }));

    expect([failed.status, stale.status]).toEqual([200, 200]);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "BANK_DECLINED" });
    expect((await eventsOf(seeded.refundId)).map((e) => e.kind)).not.toContain("PENDING");
  });

  it("edge doublon : le même événement signé livré deux fois répond 200 deux fois et n'écrit qu'un RefundEvent", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "PENDING", stripeRefundId });
    stripe.willReturn({ id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });
    const event = signed({ type: "refund.updated", object: { id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId } });

    const first = await post(event);
    const second = await post(event);

    expect([first.status, second.status]).toEqual([200, 200]);
    const withEventId = (await eventsOf(seeded.refundId)).filter((e) => e.stripeEventId === event.eventId);
    expect(withEventId).toHaveLength(1);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
  });

  it("D-13 : un remboursement et un PaymentIntent inconnus de Nolvi (fait au tableau de bord) répondent 200 sans relecture ni écriture", async () => {
    const known = await seedRefund(main, { status: "PENDING", stripeRefundId: newStripeRefundId() });
    const before = await reload(known.refundId);

    const unknownBoth = await post(signed({ type: "refund.updated", object: { id: "re_dashboard_only", status: "succeeded", payment_intent: "pi_dashboard_only" } }));
    // PaymentIntent connu mais déjà lié à un autre remboursement : aucune ligne à rattacher, donc aucune relecture non plus.
    const knownIntentNoRow = await post(signed({ type: "refund.updated", object: { id: "re_dashboard_second", status: "succeeded", payment_intent: known.paymentIntentId } }));

    expect([unknownBoth.status, knownIntentNoRow.status]).toEqual([200, 200]);
    expect(stripe.retrieveCalls).toEqual([]);
    expect(await reload(known.refundId)).toEqual(before);
  });

  it("C5 : charge.refund.updated répond 200 sans relecture ni écriture", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "PENDING", stripeRefundId });
    stripe.willReturn({ id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });
    const before = await reload(seeded.refundId);

    const res = await post(signed({ type: "charge.refund.updated", object: { id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId } }));

    expect(res.status).toBe(200);
    expect(stripe.retrieveCalls).toEqual([]);
    expect(await reload(seeded.refundId)).toEqual(before);
    expect(await eventsOf(seeded.refundId)).toHaveLength(1);
  });

  it("A2 : un remboursement relu canceled donne FAILED CANCELED si le PaymentIntent est encaissé, NOT_REQUIRED s'il est annulé", async () => {
    const collectedId = newStripeRefundId();
    const collected = await seedRefund(main, { status: "PENDING", stripeRefundId: collectedId });
    stripe.intentStatus.set(collected.paymentIntentId, "succeeded");
    stripe.willReturn({ id: collectedId, status: "canceled", payment_intent: collected.paymentIntentId });
    const debitFailedId = newStripeRefundId();
    const debitFailed = await seedRefund(main, { status: "PENDING", stripeRefundId: debitFailedId });
    stripe.intentStatus.set(debitFailed.paymentIntentId, "canceled");
    stripe.willReturn({ id: debitFailedId, status: "canceled", payment_intent: debitFailed.paymentIntentId });

    await post(signed({ type: "refund.updated", object: { id: collectedId, status: "canceled", payment_intent: collected.paymentIntentId } }));
    await post(signed({ type: "refund.updated", object: { id: debitFailedId, status: "canceled", payment_intent: debitFailed.paymentIntentId } }));

    expect(await reload(collected.refundId)).toMatchObject({ status: "FAILED", failureCode: "CANCELED" });
    expect(await reload(debitFailed.refundId)).toMatchObject({ status: "NOT_REQUIRED", failureCode: null });
  });

  it("D-14 repli : une ligne SUBMITTING sans remboursement lié adopte le remboursement de son PaymentIntent quand metadata.refundId est sa clé", async () => {
    const adoptedId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "SUBMITTING", stripeRefundId: null });
    stripe.willReturn({ id: adoptedId, status: "pending", payment_intent: seeded.paymentIntentId, metadata: { refundId: seeded.refundId } });

    const res = await post(signed({ type: "refund.updated", object: { id: adoptedId, status: "pending", payment_intent: seeded.paymentIntentId } }));

    expect(res.status).toBe(200);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "PENDING", stripeRefundId: adoptedId });
  });

  it("D-13 : metadata.refundId qui désigne la ligne d'une autre organisation est ignoré, les deux lignes restent inchangées", async () => {
    const forgedId = newStripeRefundId();
    const mine = await seedRefund(main, { status: "SUBMITTING", stripeRefundId: null });
    const theirs = await seedRefund(other, { status: "SUBMITTING", stripeRefundId: null });
    const mineBefore = await reload(mine.refundId);
    const theirsBefore = await reload(theirs.refundId);
    // Le remboursement est sur le PaymentIntent de main, mais ses métadonnées visent la ligne de l'autre organisation.
    stripe.willReturn({ id: forgedId, status: "succeeded", payment_intent: mine.paymentIntentId, metadata: { refundId: theirs.refundId } });

    const res = await post(signed({ type: "refund.updated", object: { id: forgedId, status: "succeeded", payment_intent: mine.paymentIntentId } }));

    expect(res.status).toBe(200);
    expect(await reload(mine.refundId)).toEqual(mineBefore);
    expect(await reload(theirs.refundId)).toEqual(theirsBefore);
  });

  // Ligne FAILED portant un code d'échec (RowPatch ne le couvre pas), avec son remboursement Stripe lié.
  async function seedFailed(failureCode: string) {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "FAILED", stripeRefundId });
    await app.basePrisma.refund.update({ where: { id: seeded.refundId }, data: { failureCode: failureCode as never } });
    return { ...seeded, stripeRefundId };
  }
  const failedEventsOf = async (refundId: string) => (await eventsOf(refundId)).filter((e) => e.kind === "FAILED");

  describe("CR-01 : une ligne FAILED REQUIRES_ACTION apprend l'issue Stripe (RFD-04)", () => {
    it.each([
      ["canceled", "CANCELED", { status: "canceled" }],
      ["failed (declined)", "BANK_DECLINED", { status: "failed", failure_reason: "declined" }],
    ] as const)(
      "relu %s : le code d'échec devient %s, un seul événement FAILED porte ce code et l'identifiant de l'événement, un doublon n'en ajoute pas",
      async (_label, expectedCode, stripeState) => {
        const seeded = await seedFailed("REQUIRES_ACTION");
        const failedBefore = (await failedEventsOf(seeded.refundId)).length;
        stripe.willReturn({ id: seeded.stripeRefundId, payment_intent: seeded.paymentIntentId, ...stripeState });
        const event = signed({ type: "refund.updated", object: { id: seeded.stripeRefundId, status: "requires_action", payment_intent: seeded.paymentIntentId } });

        const first = await post(event);
        const second = await post(event);

        expect([first.status, second.status]).toEqual([200, 200]);
        expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: expectedCode });
        const failed = await failedEventsOf(seeded.refundId);
        expect(failed).toHaveLength(failedBefore + 1);
        expect(failed.filter((e) => e.stripeEventId === event.eventId)).toMatchObject([{ code: expectedCode }]);
      },
    );

    it("relu encore requires_action : le code reste REQUIRES_ACTION et aucun événement FAILED n'est ajouté", async () => {
      const seeded = await seedFailed("REQUIRES_ACTION");
      const failedBefore = (await failedEventsOf(seeded.refundId)).length;
      stripe.willReturn({ id: seeded.stripeRefundId, status: "requires_action", payment_intent: seeded.paymentIntentId });

      const res = await post(signed({ type: "refund.updated", object: { id: seeded.stripeRefundId, status: "requires_action", payment_intent: seeded.paymentIntentId } }));

      expect(res.status).toBe(200);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "REQUIRES_ACTION" });
      expect(await failedEventsOf(seeded.refundId)).toHaveLength(failedBefore);
    });

    it("LATE_FAILURE : un refund.failed rejoué (relu failed, raison inconnue) garde LATE_FAILURE et n'ajoute aucun événement FAILED", async () => {
      const seeded = await seedFailed("LATE_FAILURE");
      const failedBefore = (await failedEventsOf(seeded.refundId)).length;
      stripe.willReturn({ id: seeded.stripeRefundId, status: "failed", failure_reason: "unknown", payment_intent: seeded.paymentIntentId });

      const res = await post(signed({ type: "refund.failed", object: { id: seeded.stripeRefundId, status: "failed", payment_intent: seeded.paymentIntentId } }));

      expect(res.status).toBe(200);
      expect(await reload(seeded.refundId)).toMatchObject({ status: "FAILED", failureCode: "LATE_FAILURE" });
      expect(await failedEventsOf(seeded.refundId)).toHaveLength(failedBefore);
    });
  });

  it("T-02-16 : une relecture Stripe en échec répond 500 sans rien écrire, la relivraison réussie applique ensuite l'état", async () => {
    const stripeRefundId = newStripeRefundId();
    const seeded = await seedRefund(main, { status: "PENDING", stripeRefundId });
    const before = await reload(seeded.refundId);
    stripe.willThrow(stripeRefundId, new Error("stripe injoignable"));
    const event = signed({ type: "refund.updated", object: { id: stripeRefundId, status: "pending", payment_intent: seeded.paymentIntentId } });

    const down = await post(event);

    expect(down.status).toBe(500);
    expect(await reload(seeded.refundId)).toEqual(before);
    expect(await eventsOf(seeded.refundId)).toHaveLength(1);

    stripe.willReturn({ id: stripeRefundId, status: "succeeded", payment_intent: seeded.paymentIntentId });
    const redelivered = await post(event);

    expect(redelivered.status).toBe(200);
    expect(await reload(seeded.refundId)).toMatchObject({ status: "SUCCEEDED" });
  });
});
