import { Logger } from "@nestjs/common";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { signup } from "../test-helpers/time-fixtures";
import { RefundIntentHook } from "./refund-intent.hook";
import { RefundRowsWriter } from "./refund-rows.writer";
import type { RefundDispatchJob as RefundDispatchJobType } from "./refund-dispatch.job";
import type { RefundDispatchService as RefundDispatchServiceType } from "./refund-dispatch.service";

// e2e RFD-05 (v1.4 phase 2, 02-04) : un échec de Stripe ou du crochet ne touche jamais l'avoir. Postgres RÉEL, doublure
// Stripe dont refunds.create lève une erreur de connexion tant qu'un drapeau est levé. Les cas de dernier recours forcent
// l'échec au niveau du crochet (jamais par insertIfAbsent, que le dernier recours emprunte lui aussi) : un spy sur
// RefundIntentHook.onIssued qui résout sans rien écrire, ce que laisse exactement un ROLLBACK TO SAVEPOINT.

const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    { sourceType: "FREE", description: "Prestation de conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
  ],
};
const TTC_CENTS = 12000;

describe("e2e RFD-05 : l'avoir reste valide quand Stripe est en panne, et une intention perdue devient une tâche manuelle (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let clientId: string;
  let piSeq = 0;
  let RefundDispatchJob: new (...args: never[]) => RefundDispatchJobType;
  let RefundDispatchService: new (...args: never[]) => RefundDispatchServiceType;
  let stripeDown = false;
  let createCalls = 0;
  const created: Array<{ id: string; status: string; amount: number; payment_intent: string; metadata: Record<string, string> }> = [];

  const stripeClient = {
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
      create: async (params: { amount: number; payment_intent: string; metadata?: Record<string, string> }) => {
        createCalls += 1;
        if (stripeDown) throw new Stripe.errors.StripeConnectionError({ message: "socket hang up", type: "api_error" });
        const refund = {
          id: `re_validity_${createCalls}_${Date.now()}`,
          status: "succeeded",
          amount: params.amount,
          payment_intent: params.payment_intent,
          metadata: params.metadata ?? {},
        };
        created.push(refund);
        return refund;
      },
      list: async (params: { payment_intent: string }) => ({ data: created.filter((r) => r.payment_intent === params.payment_intent) }),
      retrieve: async (id: string) => ({ id, status: "succeeded", amount: 0, payment_intent: null, metadata: {} }),
      cancel: async (id: string) => ({ id, status: "canceled", amount: 0, payment_intent: null }),
    },
    disputes: { list: async () => ({ data: [] }) },
    webhooks: new Stripe("sk_test_not_for_prod").webhooks,
  };

  async function setupOrg(ck: string): Promise<string> {
    const slug = `refund-valid-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ name: "RefundValidityOrg", slug }),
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

  async function seedPaidPayment(invoiceId: string) {
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        invoiceId,
        kind: "INVOICE",
        status: "PAID",
        amountCents: TTC_CENTS,
        paidAt: new Date(),
        stripePaymentIntentId: `pi_refund_valid_${Date.now()}_${++piSeq}`,
      },
    });
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { status: "PAID", paidAt: new Date() } });
    return payment;
  }

  const postCreditNote = (invoiceId: string) =>
    fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, { method: "POST", headers: { cookie } });
  const refundOf = (creditNoteId: string) => app.basePrisma.refund.findUniqueOrThrow({ where: { creditNoteId } });
  const refundsOf = (creditNoteId: string) => app.basePrisma.refund.findMany({ where: { orgId, creditNoteId } });
  const job = () => app._nestApp.get(RefundDispatchJob);

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, stripeClient });
    ({ RefundDispatchJob } = await import("./refund-dispatch.job"));
    ({ RefundDispatchService } = await import("./refund-dispatch.service"));
    cookie = (await signup(app, "refund-valid")).cookie;
    orgId = await setupOrg(cookie);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  beforeEach(() => {
    stripeDown = false;
    createCalls = 0;
    created.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("RFD-05 : Stripe en panne au clic, l'avoir répond 201 et reste ISSUED inchangé, le cron termine le remboursement ensuite", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    stripeDown = true;

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const shown = await fetch(`${app.baseUrl}/api/invoices/${creditNote.id}`, { headers: { cookie } });
    expect(shown.status).toBe(200);
    expect(await shown.json()).toMatchObject({ status: "ISSUED", invoiceNumber: expect.stringMatching(/^AV-/) });
    const queued = await refundOf(creditNote.id);
    expect(queued).toMatchObject({ status: "QUEUED", attempts: 1, lockedUntil: null });
    expect(queued.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    const before = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: creditNote.id } });

    // Stripe revient, la ligne devient échue : le cron l'envoie.
    stripeDown = false;
    await app.basePrisma.refund.update({ where: { id: queued.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await job().run();

    expect(await refundOf(creditNote.id)).toMatchObject({ status: "SUCCEEDED", attempts: 2 });
    const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: creditNote.id } });
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after).toMatchObject({ status: before.status, invoiceNumber: before.invoiceNumber, ttcTotal: before.ttcTotal });
    expect(after.vatSnapshot).toEqual(before.vatSnapshot);
  });

  it("RFD-05 : le cron ne lève jamais, même quand la réclamation échoue", async () => {
    const dispatch = app._nestApp.get(RefundDispatchService) as unknown as { claim: (...args: unknown[]) => Promise<unknown> };
    vi.spyOn(dispatch, "claim").mockRejectedValue(new Error("base indisponible"));

    await expect(job().run()).resolves.toBeUndefined();
  });

  it("RFD-04 / C7 : intention perdue sur une facture encaissée, une tâche MANUAL_REQUIRED (UNKNOWN) est créée et rien n'est envoyé à Stripe", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    vi.spyOn(RefundIntentHook.prototype, "onIssued").mockResolvedValue(undefined);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    const stored = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: creditNote.id } });
    expect(stored.status).toBe("ISSUED");
    const rows = await refundsOf(creditNote.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "MANUAL_REQUIRED",
      paymentId: null,
      failureCode: "UNKNOWN",
      amountCents: TTC_CENTS,
      invoiceId,
    });
    const events = await app.basePrisma.refundEvent.findMany({ where: { orgId, refundId: rows[0].id } });
    expect(events.map((e) => [e.kind, e.code])).toEqual([["CREATED", "MANUAL_REQUIRED"]]);
    await job().run();
    expect(createCalls).toBe(0);
  });

  it("T-02-40 : si la tâche de dernier recours ne peut pas être écrite, l'avoir reste émis et une erreur nomme l'avoir", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    vi.spyOn(RefundIntentHook.prototype, "onIssued").mockResolvedValue(undefined);
    vi.spyOn(RefundRowsWriter.prototype, "insertIfAbsent").mockRejectedValue(new Error("table inaccessible"));
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: creditNote.id } })).status).toBe("ISSUED");
    expect(await refundsOf(creditNote.id)).toHaveLength(0);
    const logged = error.mock.calls.map((call) => String(call[0])).filter((line) => line.includes(creditNote.id));
    expect(logged).toHaveLength(1);
    expect(logged[0]).not.toContain("table inaccessible");
  });

  it("D-06 : même crochet défaillant, une facture ISSUED non payée n'obtient aucune tâche de remboursement", async () => {
    const invoiceId = await issueInvoice();
    vi.spyOn(RefundIntentHook.prototype, "onIssued").mockResolvedValue(undefined);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    expect(await refundsOf(creditNote.id)).toHaveLength(0);
    expect(createCalls).toBe(0);
  });

  it("D-06 : même crochet défaillant, un avoir net nul n'obtient aucune tâche de remboursement", async () => {
    const invoiceId = await issueInvoice();
    await seedPaidPayment(invoiceId);
    // Totaux figés à zéro (facture finale entièrement couverte par ses acomptes) : l'avoir nie ce snapshot.
    await app.basePrisma.invoice.update({
      where: { id: invoiceId },
      data: {
        vatSnapshot: { ht: "0.00", tva: [{ rate: 20, amount: "0.00", base: "0.00" }], ttc: "0.00", regime: "NORMAL", legalMention: null },
      },
    });
    vi.spyOn(RefundIntentHook.prototype, "onIssued").mockResolvedValue(undefined);

    const res = await postCreditNote(invoiceId);

    expect(res.status).toBe(201);
    const creditNote = (await res.json()) as { id: string };
    expect(await refundsOf(creditNote.id)).toHaveLength(0);
  });
});
