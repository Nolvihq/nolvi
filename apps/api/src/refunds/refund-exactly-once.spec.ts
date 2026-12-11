import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";
import { BLOCKED_RECHECK_MS, MAX_DISPATCH_ATTEMPTS } from "./refund-backoff";
import type { RefundDispatchService as RefundDispatchServiceType } from "./refund-dispatch.service";
import { RefundRowsWriter } from "./refund-rows.writer";

// e2e RFD-01 / RFD-02 (v1.4 phase 2, 02-04) : un remboursement Stripe part une seule fois, après le commit de l'avoir,
// sur Postgres RÉEL. Le client Stripe est une doublure programmable : elle compte les appels et peut lever des erreurs
// construites avec les vraies classes du SDK. Les écarts d'état se vérifient en base, jamais sur une promesse résolue.

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const TTC_CENTS = 12000;
const { errors } = Stripe;

// Erreurs construites avec les vraies classes du SDK (type = nom de classe, lu par classifyStripeError).
const apiError500 = () => errors.StripeError.generate({ message: "boom", type: "api_error", statusCode: 500 });
const connectionError = () => new errors.StripeConnectionError({ message: "socket hang up", type: "api_error" });
const invalidRequest = (code: string) =>
  new errors.StripeInvalidRequestError({ message: "refus", type: "invalid_request_error", code, statusCode: 400 });

interface CreateCall {
  params: { payment_intent: string; amount: number; reason?: string; metadata?: Record<string, string> };
  idempotencyKey?: string;
}
interface StubRefund {
  id: string;
  status: string;
  amount: number;
  payment_intent: string;
  metadata: Record<string, string>;
}

// Doublure Stripe : refunds.create consomme d'abord la file d'erreurs programmées, puis crée un remboursement `succeeded`.
class StripeStub {
  readonly createCalls: CreateCall[] = [];
  // Ordre des appels : "create:<clé>" et "list".
  readonly calls: string[] = [];
  readonly listCalls: string[] = [];
  readonly created: StubRefund[] = [];
  readonly errorQueue: unknown[] = [];
  // Latence simulée de refunds.create : garde un envoi « en vol » pendant qu'un second passage démarre.
  createDelayMs = 0;
  // Remboursements déjà présents côté Stripe (cas d'un plantage après l'appel) : renvoyés par list.
  readonly preexisting: StubRefund[] = [];
  private seq = 0;
  private readonly webhooks = new Stripe("sk_test_not_for_prod").webhooks;

  readonly client = {
    paymentIntents: {
      create: async () => ({ id: "pi_unused", client_secret: "unused" }),
      retrieve: async (id: string) => ({
        id,
        client_secret: "unused",
        status: "succeeded",
        latest_charge: { payment_method_details: { type: "card" } },
      }),
      cancel: async (id: string) => ({ id, status: "canceled" }),
    },
    refunds: {
      create: async (params: CreateCall["params"], options?: { idempotencyKey?: string }) => {
        this.createCalls.push({ params, idempotencyKey: options?.idempotencyKey });
        this.calls.push(`create:${options?.idempotencyKey}`);
        if (this.createDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.createDelayMs));
        const failure = this.errorQueue.shift();
        if (failure !== undefined) throw failure;
        const refund: StubRefund = {
          id: `re_stub_${++this.seq}`,
          status: "succeeded",
          amount: params.amount,
          payment_intent: params.payment_intent,
          metadata: params.metadata ?? {},
        };
        this.created.push(refund);
        return refund;
      },
      list: async (params: { payment_intent: string }) => {
        this.listCalls.push(params.payment_intent);
        this.calls.push("list");
        return { data: [...this.preexisting, ...this.created].filter((r) => r.payment_intent === params.payment_intent) };
      },
      retrieve: async (id: string) => ({ id, status: "succeeded", amount: 0, payment_intent: null, metadata: {} }),
      cancel: async (id: string) => ({ id, status: "canceled", amount: 0, payment_intent: null }),
    },
    disputes: { list: async () => ({ data: [] }) },
    webhooks: this.webhooks,
  };

  reset(): void {
    this.createCalls.length = 0;
    this.listCalls.length = 0;
    this.calls.length = 0;
    this.created.length = 0;
    this.errorQueue.length = 0;
    this.createDelayMs = 0;
    this.preexisting.length = 0;
  }
}

describe("e2e RFD-01 : un clic sur l'avoir envoie un seul remboursement Stripe, après le commit (real Postgres)", () => {
  const stripe = new StripeStub();
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let clientId: string;
  let piSeq = 0;
  // Import différé : le service charge @nolvi/db, qui exige DATABASE_URL (posé par bootTestApp).
  let RefundDispatchService: new (...args: never[]) => RefundDispatchServiceType;

  async function setupOrg(ck: string): Promise<string> {
    const slug = `refund-once-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ name: "RefundOnceOrg", slug }),
    });
    const org = (await created.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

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

  // Paiement Stripe PAID rattaché à la facture, puis facture PAID.
  async function seedPaidPayment(invoiceId: string) {
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents: TTC_CENTS,
        paidAt: new Date(),
        stripePaymentIntentId: `pi_refund_once_${Date.now()}_${++piSeq}`,
      },
    });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt: new Date() } });
    return payment;
  }

  const postCreditNote = (invoiceId: string) =>
    fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, { method: "POST", headers: { cookie } });

  const refundOf = (creditNoteId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId } });
  const eventsOf = async (refundId: string) =>
    (await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId }, orderBy: { occurredAt: "asc" } })).map((e) => e.kind);

  // Facture payée, avoir émis SANS envoi en ligne (dispatchOne neutralisé le temps du POST) : retourne la ligne QUEUED.
  // Le test pilote ensuite lui-même les passages du dispatch.
  async function seedQueuedRefund(): Promise<{ creditNoteId: string; refundId: string; paymentIntentId: string }> {
    const invoiceId = await issueInvoice();
    const payment = await seedPaidPayment(invoiceId);
    const dispatch = app._nestApp.get(RefundDispatchService);
    const original = dispatch.dispatchOne.bind(dispatch);
    dispatch.dispatchOne = async () => undefined;
    try {
      const res = await postCreditNote(invoiceId);
      expect(res.status).toBe(201);
      const creditNote = (await res.json()) as { id: string };
      const row = await refundOf(creditNote.id);
      expect(row.status).toBe("QUEUED");
      return { creditNoteId: creditNote.id, refundId: row.id, paymentIntentId: payment.stripePaymentIntentId };
    } finally {
      dispatch.dispatchOne = original;
    }
  }

  const makeDue = (refundId: string) =>
    app.basePrisma.refund.update({ where: { id: refundId }, data: { nextAttemptAt: new Date(Date.now() - 1000), lockedUntil: null } });
  const dispatchDue = () => app._nestApp.get(RefundDispatchService).dispatchDue(new Date());
  const reload = (refundId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { id: refundId } });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    ({ RefundDispatchService } = await import("./refund-dispatch.service"));
    cookie = (await signup(app, "refund-once")).cookie;
    orgId = await setupOrg(cookie);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  beforeEach(() => stripe.reset());
  afterEach(() => {
    stripe.reset();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("RFD-01 : un clic sur l'avoir d'une facture payée Stripe appelle refunds.create une fois, la ligne finit SUCCEEDED", async () => {
    const invoiceId = await issueInvoice();
    const payment = await seedPaidPayment(invoiceId);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const row = await refundOf(creditNote.id);
    expect(stripe.createCalls).toHaveLength(1);
    expect(stripe.createCalls[0].params).toEqual({
      payment_intent: payment.stripePaymentIntentId,
      amount: TTC_CENTS,
      reason: "requested_by_customer",
      metadata: { refundId: row.id, creditNoteId: creditNote.id },
    });
    expect(stripe.createCalls[0].idempotencyKey).toBe(`refund:${row.id}:0`);
    expect(row).toMatchObject({ status: "SUCCEEDED", stripeRefundId: stripe.created[0].id, attempts: 1, keyAttempt: 0, lockedUntil: null });
    expect(row.succeededAt).not.toBeNull();
    expect(await eventsOf(row.id)).toEqual(["CREATED", "SUBMITTED", "SUCCEEDED"]);
  });
  it("D-03 : deux passages du dispatch lancés ensemble sur la même ligne QUEUED n'appellent refunds.create qu'une fois", async () => {
    const { refundId } = await seedQueuedRefund();
    await makeDue(refundId);

    await Promise.all([dispatchDue(), dispatchDue()]);

    expect(stripe.createCalls).toHaveLength(1);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", attempts: 1 });
  });

  it("D-03 : un envoi encore en vol n'est pas repris par un second passage qui démarre pendant l'appel Stripe", async () => {
    const { refundId } = await seedQueuedRefund();
    await makeDue(refundId);
    stripe.createDelayMs = 600;

    const first = dispatchDue();
    // Le premier passage a réclamé la ligne et attend Stripe : le second ne doit ni la réclamer ni l'envoyer.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await dispatchDue()).toBe(0);
    await first;

    expect(stripe.createCalls).toHaveLength(1);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", attempts: 1 });
  });

  it("D-03 : une ligne laissée SUBMITTING (plantage après l'appel) adopte le remboursement Stripe existant sans en créer un autre", async () => {
    const { refundId, paymentIntentId } = await seedQueuedRefund();
    await app.basePrisma.refund.update({
      where: { id: refundId },
      data: {
        status: "SUBMITTING",
        attempts: 1,
        submitStartedAt: new Date(Date.now() - 600_000),
        lockedUntil: new Date(Date.now() - 1000),
        nextAttemptAt: new Date(Date.now() - 1000),
      },
    });
    stripe.preexisting.push({
      id: "re_preexisting",
      status: "succeeded",
      amount: TTC_CENTS,
      payment_intent: paymentIntentId,
      metadata: { refundId },
    });

    await dispatchDue();

    expect(stripe.createCalls).toHaveLength(0);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", stripeRefundId: "re_preexisting", attempts: 1, lockedUntil: null });
  });

  it("D-03 : un remboursement Stripe échoué d'un essai antérieur n'est jamais adopté, un nouvel envoi a lieu", async () => {
    const { refundId, paymentIntentId } = await seedQueuedRefund();
    await app.basePrisma.refund.update({
      where: { id: refundId },
      data: { submitStartedAt: new Date(Date.now() - 600_000), attempts: 1, nextAttemptAt: new Date(Date.now() - 1000) },
    });
    stripe.preexisting.push({ id: "re_old_failed", status: "failed", amount: TTC_CENTS, payment_intent: paymentIntentId, metadata: { refundId } });

    await dispatchDue();

    expect(stripe.createCalls).toHaveLength(1);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", stripeRefundId: stripe.created[0].id });
  });

  it("C4 : après un 5xx, la tentative suivante liste d'abord puis envoie avec la clé refund:<id>:1", async () => {
    const { refundId } = await seedQueuedRefund();
    stripe.errorQueue.push(apiError500());
    await makeDue(refundId);

    await dispatchDue();

    expect(await reload(refundId)).toMatchObject({ status: "QUEUED", keyAttempt: 1, attempts: 1, lockedUntil: null });
    await makeDue(refundId);
    await dispatchDue();

    expect(stripe.calls).toEqual([`create:refund:${refundId}:0`, "list", "list", `create:refund:${refundId}:1`]);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", keyAttempt: 1, attempts: 2 });
  });

  it("C4 : après une erreur de connexion sans réponse, la tentative suivante réutilise la même clé refund:<id>:0", async () => {
    const { refundId } = await seedQueuedRefund();
    stripe.errorQueue.push(connectionError());
    await makeDue(refundId);

    await dispatchDue();
    await makeDue(refundId);
    await dispatchDue();

    expect(stripe.createCalls.map((c) => c.idempotencyKey)).toEqual([`refund:${refundId}:0`, `refund:${refundId}:0`]);
    expect(await reload(refundId)).toMatchObject({ status: "SUCCEEDED", keyAttempt: 0 });
  });

  it("D-18 : charge_already_refunded termine FAILED ALREADY_REFUNDED, la clé change et aucun nouvel envoi n'a lieu", async () => {
    const { refundId } = await seedQueuedRefund();
    stripe.errorQueue.push(invalidRequest("charge_already_refunded"));
    await makeDue(refundId);

    await dispatchDue();

    expect(await reload(refundId)).toMatchObject({
      status: "FAILED",
      failureCode: "ALREADY_REFUNDED",
      keyAttempt: 1,
      lockedUntil: null,
      nextAttemptAt: null,
    });
    // Même rendue échue, une ligne FAILED n'est plus jamais réclamée : aucun second envoi.
    await makeDue(refundId);
    await dispatchDue();
    expect(stripe.createCalls).toHaveLength(1);
    expect((await reload(refundId)).status).toBe("FAILED");
    expect(await eventsOf(refundId)).toEqual(["CREATED", "SUBMITTED", "FAILED"]);
  });

  it("C3 : charge_disputed bloque la ligne en DISPUTE_OPEN (jamais FAILED), reprise dans une heure, la clé change", async () => {
    const { refundId } = await seedQueuedRefund();
    stripe.errorQueue.push(invalidRequest("charge_disputed"));
    await makeDue(refundId);
    const before = Date.now();

    await dispatchDue();

    const row = await reload(refundId);
    expect(row).toMatchObject({ status: "BLOCKED", blockReason: "DISPUTE_OPEN", keyAttempt: 1, attempts: 0, lockedUntil: null });
    expect(Math.abs(row.nextAttemptAt!.getTime() - (before + BLOCKED_RECHECK_MS))).toBeLessThan(60_000);
    expect(await eventsOf(refundId)).toEqual(["CREATED", "SUBMITTED", "BLOCKED"]);
  });

  it("D-18 : six erreurs de connexion de suite terminent FAILED RETRIES_EXHAUSTED", async () => {
    const { refundId } = await seedQueuedRefund();
    for (let attempt = 1; attempt <= MAX_DISPATCH_ATTEMPTS; attempt++) {
      stripe.errorQueue.push(connectionError());
      await makeDue(refundId);
      await dispatchDue();
    }

    expect(stripe.createCalls).toHaveLength(MAX_DISPATCH_ATTEMPTS);
    expect(await reload(refundId)).toMatchObject({
      status: "FAILED",
      failureCode: "RETRIES_EXHAUSTED",
      attempts: MAX_DISPATCH_ATTEMPTS,
      lockedUntil: null,
      nextAttemptAt: null,
    });
  });

  it("Course bail / statut : une ligne passée MANUAL_DONE après la réclamation n'est jamais envoyée à Stripe", async () => {
    const { refundId } = await seedQueuedRefund();
    await makeDue(refundId);
    // Interstice documenté : juste avant l'écriture SUBMITTING (premier acte après la réclamation), le propriétaire marque
    // la ligne faite à la main. L'écriture gardée par le statut doit alors ne rien écrire et stopper l'envoi.
    const original = RefundRowsWriter.prototype.transition;
    vi.spyOn(RefundRowsWriter.prototype, "transition").mockImplementation(async function (this: RefundRowsWriter, tx, args) {
      if (args.to === "SUBMITTING") {
        await app.basePrisma.refund.update({ where: { id: refundId }, data: { status: "MANUAL_DONE" } });
      }
      return original.call(this, tx, args);
    });

    await dispatchDue();

    expect(stripe.createCalls).toHaveLength(0);
    expect(await reload(refundId)).toMatchObject({ status: "MANUAL_DONE", attempts: 0 });
  });
});
