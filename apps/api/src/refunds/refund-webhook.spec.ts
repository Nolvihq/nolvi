import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";
import type { RefundDispatchService as RefundDispatchServiceType } from "./refund-dispatch.service";

// e2e RFD-02 (v1.4 phase 2, 02-05) : le statut du remboursement suit Stripe par webhook signé, sur Postgres RÉEL.
// Le client Stripe est une doublure programmable : refunds.retrieve renvoie ce que le test a décidé (jamais ce que dit la
// charge utile de l'événement), ce qui prouve que le statut vient de la relecture et pas de l'événement. Les écarts
// d'état se vérifient en base. La signature HMAC est locale (generateTestHeaderString), aucun appel réseau.

const WEBHOOK_SECRET = "whsec_test_secret_refund_webhook";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const TTC_CENTS = 12000;
const FAR_FUTURE_MS = 365 * 86_400_000;

interface StubRefund {
  id: string;
  status: string;
  amount: number;
  payment_intent: string | null;
  failure_reason?: string | null;
  metadata: Record<string, string>;
}

// Doublure Stripe : retrieve rejoue le script du test (un objet ou une erreur par identifiant) et compte les appels.
class StripeStub {
  readonly retrieveCalls: string[] = [];
  private readonly script = new Map<string, StubRefund | Error>();
  // Statut du PaymentIntent relu pour départager `canceled` (absent : succeeded).
  readonly intentStatus = new Map<string, string>();
  private readonly webhooks = new Stripe("sk_test_not_for_prod").webhooks;

  readonly client = {
    paymentIntents: {
      create: async () => ({ id: "pi_unused", client_secret: "unused" }),
      retrieve: async (id: string) => ({
        id,
        client_secret: "unused",
        status: this.intentStatus.get(id) ?? "succeeded",
        latest_charge: { payment_method_details: { type: "card" } },
      }),
      cancel: async (id: string) => ({ id, status: "canceled" }),
    },
    refunds: {
      create: async () => {
        throw new Error("refunds.create ne doit pas être appelé par le webhook");
      },
      list: async () => ({ data: [] }),
      retrieve: async (id: string) => {
        this.retrieveCalls.push(id);
        const answer = this.script.get(id);
        if (answer instanceof Error) throw answer;
        if (answer === undefined) throw new Error(`retrieve non programmé pour ${id}`);
        return answer;
      },
      cancel: async (id: string) => ({ id, status: "canceled", amount: 0, payment_intent: null }),
    },
    disputes: { list: async () => ({ data: [] }) },
    webhooks: this.webhooks,
  };

  // Programme la réponse de retrieve pour un remboursement Stripe.
  willReturn(refund: Partial<StubRefund> & { id: string; status: string }): void {
    this.script.set(refund.id, { amount: TTC_CENTS, payment_intent: null, metadata: {}, ...refund });
  }

  willThrow(id: string, error: Error): void {
    this.script.set(id, error);
  }

  reset(): void {
    this.retrieveCalls.length = 0;
    this.script.clear();
    this.intentStatus.clear();
  }
}

interface OrgCtx {
  cookie: string;
  orgId: string;
  clientId: string;
}

// Ligne de test : l'avoir, le remboursement local et le paiement sur lequel Stripe l'a (ou non) rattaché.
interface Seeded {
  creditNoteId: string;
  refundId: string;
  paymentId: string;
  paymentIntentId: string;
}

describe("e2e RFD-02 : le webhook de remboursement applique l'état relu chez Stripe (real Postgres)", () => {
  const stripe = new StripeStub();
  const signer = new Stripe("sk_test_not_for_prod");
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let main: OrgCtx;
  let other: OrgCtx;
  let seq = 0;
  let RefundDispatchService: new (...args: never[]) => RefundDispatchServiceType;

  async function setupOrg(cookie: string, label: string): Promise<string> {
    const slug = `refund-hook-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: `RefundHook${label}`, slug }),
    });
    const org = (await created.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  async function bootOrg(label: string): Promise<OrgCtx> {
    const { cookie } = await signup(app, `refund-hook-${label}`);
    const orgId = await setupOrg(cookie, label);
    await seedIssuableIdentity(app, orgId);
    return { cookie, orgId, clientId: await createIssuableClient(app, orgId) };
  }

  // Facture payée Stripe + avoir émis SANS envoi en ligne (dispatchOne neutralisé le temps du POST) : ligne QUEUED.
  // `patch` la place ensuite dans l'état voulu (PENDING, SUBMITTING, SUCCEEDED...), comme le ferait l'historique réel.
  async function seedRefund(ctx: OrgCtx, patch: { status: string; stripeRefundId: string | null }): Promise<Seeded> {
    const draft = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ctx.cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: ctx.clientId }),
    });
    expect(draft.status).toBe(201);
    const { id: invoiceId } = (await draft.json()) as { id: string };
    const issued = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/issue`, { method: "POST", headers: { cookie: ctx.cookie } });
    expect(issued.status).toBe(201);
    const paymentIntentId = `pi_refund_hook_${Date.now()}_${++seq}`;
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId: ctx.orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents: TTC_CENTS,
        paidAt: new Date(),
        stripePaymentIntentId: paymentIntentId,
      },
    });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt: new Date() } });

    const dispatch = app._nestApp.get(RefundDispatchService);
    const original = dispatch.dispatchOne.bind(dispatch);
    dispatch.dispatchOne = async () => undefined;
    try {
      const res = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, { method: "POST", headers: { cookie: ctx.cookie } });
      expect(res.status).toBe(201);
      const creditNote = (await res.json()) as { id: string };
      const row = await app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId: creditNote.id } });
      await app.basePrisma.refund.update({
        where: { id: row.id },
        data: {
          status: patch.status as never,
          stripeRefundId: patch.stripeRefundId,
          submitStartedAt: new Date(),
          // Jamais réclamée par le cron d'envoi pendant le test.
          nextAttemptAt: new Date(Date.now() + FAR_FUTURE_MS),
          lockedUntil: null,
          succeededAt: patch.status === "SUCCEEDED" ? new Date() : null,
        },
      });
      return { creditNoteId: creditNote.id, refundId: row.id, paymentId: payment.id, paymentIntentId };
    } finally {
      dispatch.dispatchOne = original;
    }
  }

  function newStripeRefundId(): string {
    return `re_hook_${Date.now()}_${++seq}`;
  }

  // Événement signé. La charge utile est volontairement trompeuse quand le test le demande : elle ne compte pas.
  function signed(args: { type: string; object: Record<string, unknown>; eventId?: string }) {
    const payload = JSON.stringify({
      id: args.eventId ?? `evt_hook_${Date.now()}_${++seq}`,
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
    ({ RefundDispatchService } = await import("./refund-dispatch.service"));
    main = await bootOrg("main");
    other = await bootOrg("other");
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
