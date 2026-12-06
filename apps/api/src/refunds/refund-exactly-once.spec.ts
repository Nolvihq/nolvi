import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";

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
  readonly listCalls: string[] = [];
  readonly created: StubRefund[] = [];
  readonly errorQueue: unknown[] = [];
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
    this.created.length = 0;
    this.errorQueue.length = 0;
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

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripe.client });
    cookie = (await signup(app, "refund-once")).cookie;
    orgId = await setupOrg(cookie);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  beforeEach(() => stripe.reset());
  afterEach(() => stripe.reset());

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
    expect(row).toMatchObject({ status: "SUCCEEDED", stripeRefundId: "re_stub_1", attempts: 1, keyAttempt: 0, lockedUntil: null });
    expect(row.succeededAt).not.toBeNull();
    expect(await eventsOf(row.id)).toEqual(["CREATED", "SUBMITTED", "SUCCEEDED"]);
  });
});
