import { expect } from "vitest";
import Stripe from "stripe";
import { createIssuableClient, seedIssuableIdentity } from "./legal-fixtures";
import { signup, type TestApp } from "./time-fixtures";

// Aide e2e partagée des specs de remboursement Stripe (webhook, relevé) : doublure Stripe programmable, organisation
// prête à émettre, ligne Refund posée dans un état donné. Hors `.spec.ts` : fichier d'aide, pas une suite.

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
export const TTC_CENTS = 12000;
const FAR_FUTURE_MS = 365 * 86_400_000;
let seq = 0;

export interface StubRefund {
  id: string;
  status: string;
  amount: number;
  payment_intent: string | null;
  failure_reason?: string | null;
  metadata: Record<string, string>;
}

// Doublure Stripe : retrieve rejoue le script du test (un objet ou une erreur par identifiant) et compte les appels.
export class StripeStub {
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

export interface OrgCtx {
  cookie: string;
  orgId: string;
  clientId: string;
}

// Ligne de test : l'avoir, le remboursement local et le paiement sur lequel Stripe l'a (ou non) rattaché.
export interface Seeded {
  creditNoteId: string;
  refundId: string;
  paymentId: string;
  paymentIntentId: string;
}

export function nextSeq(): number {
  return ++seq;
}

export function newStripeRefundId(): string {
  return `re_hook_${Date.now()}_${++seq}`;
}

async function setupOrg(app: TestApp, cookie: string, label: string): Promise<string> {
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

export async function bootRefundOrg(app: TestApp, label: string): Promise<OrgCtx> {
  const { cookie } = await signup(app, `refund-hook-${label}`);
  const orgId = await setupOrg(app, cookie, label);
  await seedIssuableIdentity(app, orgId);
  return { cookie, orgId, clientId: await createIssuableClient(app, orgId) };
}

// Ce que le test impose à la ligne après l'émission de l'avoir (état de départ, remboursement Stripe lié ou non).
export interface RowPatch {
  status: string;
  stripeRefundId: string | null;
  lastCheckedAt?: Date | null;
  succeededAt?: Date | null;
}

// Facture payée Stripe + avoir émis SANS envoi en ligne (dispatchOne neutralisé le temps du POST) : ligne QUEUED, que
// `patch` place ensuite dans l'état voulu (PENDING, SUBMITTING, SUCCEEDED...), comme le ferait l'historique réel.
export async function seedRefundRow(app: TestApp, ctx: OrgCtx, patch: RowPatch): Promise<Seeded> {
  // Import différé : le service charge @nolvi/db, qui exige DATABASE_URL (posé par bootTestApp).
  const { RefundDispatchService } = await import("../refunds/refund-dispatch.service");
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
        lastCheckedAt: patch.lastCheckedAt ?? null,
        succeededAt: patch.succeededAt !== undefined ? patch.succeededAt : patch.status === "SUCCEEDED" ? new Date() : null,
      },
    });
    return { creditNoteId: creditNote.id, refundId: row.id, paymentId: payment.id, paymentIntentId };
  } finally {
    dispatch.dispatchOne = original;
  }
}
