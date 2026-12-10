import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import type { InvoiceDetailDto } from "@nolvi/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";

// e2e C6 / D-01 (v1.4 phase 2, 02-06) : le détail d'une facture porte le plan de remboursement de son futur avoir,
// calculé en base seulement. Postgres RÉEL, doublure Stripe qui compte retrieve et disputes.list : un GET n'en appelle
// aucun (T-02-22).

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
// HT 100, TVA 20 % : TTC 120.
const TTC_CENTS = 12000;
const PARTIAL_COLLECTED_CENTS = 10000;

describe("e2e C6 : plan de remboursement du détail de facture, base seule (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let clientId: string;
  let piSeq = 0;
  let retrieveCalls = 0;
  let disputeListCalls = 0;

  const stripeClient = {
    paymentIntents: {
      create: async () => ({ id: "pi_unused", client_secret: "unused" }),
      retrieve: async (id: string) => {
        retrieveCalls += 1;
        return { id, client_secret: "unused", status: "succeeded", latest_charge: { payment_method_details: { type: "card" } } };
      },
      cancel: async (id: string) => ({ id, status: "canceled" }),
    },
    refunds: {
      create: async (params: { amount: number; payment_intent: string; metadata?: Record<string, string> }) => ({
        id: `re_plan_${Date.now()}`,
        status: "succeeded",
        amount: params.amount,
        payment_intent: params.payment_intent,
        metadata: params.metadata ?? {},
      }),
      list: async () => ({ data: [] }),
      retrieve: async (id: string) => ({ id, status: "succeeded", amount: 0, payment_intent: null, metadata: {} }),
      cancel: async (id: string) => ({ id, status: "canceled", amount: 0, payment_intent: null }),
    },
    disputes: {
      list: async () => {
        disputeListCalls += 1;
        return { data: [] };
      },
    },
    webhooks: new Stripe("sk_test_not_for_prod").webhooks,
  };

  async function setupOrg(ck: string): Promise<string> {
    const slug = `refund-plan-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ name: "RefundPlanOrg", slug }),
    });
    const org = (await created.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  async function createDraft(): Promise<string> {
    const res = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function issueInvoice(): Promise<string> {
    const id = await createDraft();
    const issued = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers: { cookie } });
    expect(issued.status).toBe(201);
    return id;
  }

  async function seedPaidPayment(invoiceId: string, amountCents = TTC_CENTS): Promise<void> {
    await app.basePrisma.payment.create({
      data: {
        orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents,
        paidAt: new Date(),
        stripePaymentIntentId: `pi_refund_plan_${Date.now()}_${++piSeq}`,
      },
    });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt: new Date() } });
  }

  async function detail(id: string): Promise<InvoiceDetailDto> {
    const res = await fetch(`${app.baseUrl}/api/invoices/${id}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as InvoiceDetailDto;
  }

  // Détail lu en mesurant les appels Stripe de part et d'autre : le delta doit être nul.
  async function detailWithoutStripe(id: string): Promise<InvoiceDetailDto> {
    const before = { retrieve: retrieveCalls, disputes: disputeListCalls };
    const result = await detail(id);
    expect({ retrieve: retrieveCalls, disputes: disputeListCalls }).toEqual(before);
    return result;
  }

  const postCreditNote = (invoiceId: string) =>
    fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, { method: "POST", headers: { cookie } });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient });
    cookie = (await signup(app, "refund-plan")).cookie;
    orgId = await setupOrg(cookie);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("facture payée par Stripe : plan STRIPE au montant encaissé, sans écart, sans remboursement encore", async () => {
    const id = await issueInvoice();
    await seedPaidPayment(id);

    const result = await detailWithoutStripe(id);

    expect(result.refundPlan).toEqual({ kind: "STRIPE", amountCents: TTC_CENTS, amountDiffers: false });
    expect(result.creditNoteRefund).toBeNull();
  });

  it("D-08 : le montant encaissé diffère du total de l'avoir, amountDiffers est vrai et le montant est celui du paiement", async () => {
    const id = await issueInvoice();
    await seedPaidPayment(id, PARTIAL_COLLECTED_CENTS);

    const result = await detailWithoutStripe(id);

    expect(result.refundPlan).toEqual({ kind: "STRIPE", amountCents: PARTIAL_COLLECTED_CENTS, amountDiffers: true });
  });

  it("facture payée hors Stripe : plan MANUAL au total de la facture", async () => {
    const id = await issueInvoice();
    const paid = await fetch(`${app.baseUrl}/api/invoices/${id}/mark-paid`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ method: "TRANSFER" }),
    });
    expect(paid.status).toBe(200);

    const result = await detailWithoutStripe(id);

    expect(result.refundPlan).toEqual({ kind: "MANUAL", amountCents: TTC_CENTS, amountDiffers: false });
  });

  it("facture émise non payée : plan NONE, rien à annoncer", async () => {
    const id = await issueInvoice();

    const result = await detailWithoutStripe(id);

    expect(result.refundPlan).toEqual({ kind: "NONE", amountCents: null, amountDiffers: false });
    expect(result.creditNoteRefund).toBeNull();
  });

  it("brouillon : pas de plan", async () => {
    const id = await createDraft();

    const result = await detailWithoutStripe(id);

    expect(result.refundPlan).toBeNull();
    expect(result.creditNoteRefund).toBeNull();
  });

  it("après l'avoir : l'original n'a plus de plan et porte le statut du remboursement, l'avoir n'a pas de plan", async () => {
    const id = await issueInvoice();
    await seedPaidPayment(id);
    const res = await postCreditNote(id);
    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const row = await app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId: creditNote.id } });

    const original = await detailWithoutStripe(id);
    const creditNoteDetail = await detailWithoutStripe(creditNote.id);

    expect(original.refundPlan).toBeNull();
    expect(original.creditNoteRefund).toEqual({ status: row.status });
    expect(creditNoteDetail.refundPlan).toBeNull();
  });
});
