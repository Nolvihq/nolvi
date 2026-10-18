import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";

// e2e INV-08 — Stripe capture -> facture ISSUED->PAID (idempotent, forward-only) sur Postgres RÉEL.
// Réutilise le harnais webhook signé de payments/stripe-webhook.spec.ts (generateTestHeaderString +
// constructEvent, AUCUN appel réseau Stripe — HMAC purement local).
//
// Prouve :
//  - pay-link : POST :id/pay-link crée un Payment(invoiceId, PENDING, stripePaymentIntentId) pour ttcTotal.
//  - INV-08 (T-02-25) : payment_intent.succeeded signé -> facture PAID + paidAt.
//  - Idempotence : rejouer le MÊME event.id -> facture toujours PAID (une seule transition), pas d'erreur.
//  - Régression v1.1 (T-02-25) : un payment_intent.succeeded sur un Payment SANS invoiceId (acompte
//    projet) ne touche AUCUNE facture.

const WEBHOOK_SECRET = "whsec_test_secret_kessel_e2e";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const SIGNUP = "/api/auth/sign-up/email";
const CREATE_ORG = "/api/auth/organization/create";
const SET_ACTIVE = "/api/auth/organization/set-active";

// Corps de création : une ligne libre (HT 100, TVA 20% -> TTC 120). dueDate future (pas overdue ici).
const DRAFT_BODY = {
  dueDate: "2030-01-01T00:00:00.000Z",
  freeLines: [
    {
      sourceType: "FREE",
      description: "Prestation de conseil",
      quantity: "2",
      unitPrice: "50",
      vatRate: 0.2,
      position: 0,
    },
  ],
};

function cookieFrom(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  return raw
    .split(/,(?=[^;]+=[^;]+)/)
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
}

/** Construit un payload Stripe payment_intent.succeeded signé (mirror stripe-webhook.spec.ts). */
function buildSignedWebhookRequest(
  stripe: Stripe,
  piId: string,
  orgId: string,
  eventId?: string,
) {
  const payload = JSON.stringify({
    id: eventId ?? `evt_inv_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: piId,
        object: "payment_intent",
        status: "succeeded",
        metadata: { orgId }, // cross-check uniquement (T-3-iso) — jamais l'autorité
      },
    },
  });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return { payload, header };
}

describe("e2e INV-08 — invoice PAID sync via Stripe webhook (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let issuableClientId: string;
  let stripeInstance: Stripe;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@kessel.test`,
        password: "Sup3r-Secret-Pw!",
        name: label,
      }),
    });
    expect([200, 201]).toContain(res.status);
    return cookieFrom(res);
  }

  async function setupOrg(ck: string, name: string): Promise<string> {
    const createRes = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}` }),
    });
    const org = (await createRes.json()) as { id: string };
    await fetch(`${app.baseUrl}${SET_ACTIVE}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ organizationId: org.id }),
    });
    return org.id;
  }

  // Crée un DRAFT puis l'émet -> retourne l'id de la facture ISSUED.
  async function issueInvoice(ck: string): Promise<string> {
    const draftRes = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: ck },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: issuableClientId }),
    });
    expect(draftRes.status).toBe(201);
    const draft = (await draftRes.json()) as { id: string };
    const issueRes = await fetch(`${app.baseUrl}/api/invoices/${draft.id}/issue`, {
      method: "POST",
      headers: { cookie: ck },
    });
    expect(issueRes.status).toBe(201);
    return draft.id;
  }

  async function postWebhook(payload: string, header: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    stripeInstance = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    cookie = await signup("inv-pay");
    orgId = await setupOrg(cookie, "InvPayOrg");
    await seedIssuableIdentity(app, orgId);
    issuableClientId = await createIssuableClient(app, orgId);
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("pay-link : POST :id/pay-link crée un Payment(invoiceId, PENDING) pour ttcTotal", async () => {
    const invoiceId = await issueInvoice(cookie);

    const res = await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/pay-link`, {
      method: "POST",
      headers: { cookie },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { clientSecret: string };
    expect(body.clientSecret).toBeTruthy();

    const payment = await app.basePrisma.payment.findFirst({ where: { invoiceId } });
    expect(payment).toBeTruthy();
    expect(payment?.status).toBe("PENDING");
    expect(payment?.kind).toBe("BALANCE");
    expect(payment?.stripePaymentIntentId).toBeTruthy();
  });

  it("pay-link non émise -> 400 (facture DRAFT)", async () => {
    const draftRes = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: issuableClientId }),
    });
    const draft = (await draftRes.json()) as { id: string };
    const res = await fetch(`${app.baseUrl}/api/invoices/${draft.id}/pay-link`, {
      method: "POST",
      headers: { cookie },
    });
    expect(res.status).toBe(400);
  });

  it("INV-08 : payment_intent.succeeded -> facture ISSUED->PAID + paidAt", async () => {
    const invoiceId = await issueInvoice(cookie);
    await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/pay-link`, {
      method: "POST",
      headers: { cookie },
    });
    const payment = await app.basePrisma.payment.findFirst({ where: { invoiceId } });
    const piId = payment!.stripePaymentIntentId;

    const { payload, header } = buildSignedWebhookRequest(stripeInstance, piId, orgId);
    const res = await postWebhook(payload, header);
    expect(res.status).toBe(200);

    const invoice = await app.basePrisma.invoice.findUnique({ where: { id: invoiceId } });
    expect(invoice?.status).toBe("PAID");
    expect(invoice?.paidAt).toBeTruthy();
  });

  it("idempotence (T-02-25) : rejouer le même event -> facture toujours PAID, pas d'erreur", async () => {
    const invoiceId = await issueInvoice(cookie);
    await fetch(`${app.baseUrl}/api/invoices/${invoiceId}/pay-link`, {
      method: "POST",
      headers: { cookie },
    });
    const payment = await app.basePrisma.payment.findFirst({ where: { invoiceId } });
    const piId = payment!.stripePaymentIntentId;
    const fixedEventId = `evt_inv_replay_${Date.now()}`;

    const { payload, header } = buildSignedWebhookRequest(stripeInstance, piId, orgId, fixedEventId);

    const res1 = await postWebhook(payload, header);
    expect(res1.status).toBe(200);

    // 2e envoi (même event.id) — idempotent via ProcessedStripeEvent, aucune re-transition.
    const header2 = stripeInstance.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    const res2 = await postWebhook(payload, header2);
    expect(res2.status).toBe(200);

    const invoice = await app.basePrisma.invoice.findUnique({ where: { id: invoiceId } });
    expect(invoice?.status).toBe("PAID");

    const processedCount = await app.basePrisma.processedStripeEvent.count({
      where: { eventId: fixedEventId },
    });
    expect(processedCount).toBe(1);
  });

  it("régression v1.1 : succeeded d'un Payment SANS invoiceId ne touche aucune facture", async () => {
    // Facture témoin ISSUED (non payée) — ne doit PAS être affectée par un webhook sans invoiceId.
    const witnessId = await issueInvoice(cookie);

    // Payment acompte-style : invoiceId null, projectId null (nullable INV-08), PI dédié.
    const piId = `pi_no_invoice_${Date.now()}`;
    await app.basePrisma.payment.create({
      data: {
        orgId,
        projectId: null,
        invoiceId: null,
        stripePaymentIntentId: piId,
        kind: "DEPOSIT",
        status: "PENDING",
        amountCents: 12345,
        currency: "EUR",
      },
    });

    const { payload, header } = buildSignedWebhookRequest(stripeInstance, piId, orgId);
    const res = await postWebhook(payload, header);
    expect(res.status).toBe(200);

    // Le Payment est PAID, mais la facture témoin reste ISSUED (aucune transition parasite).
    const payment = await app.basePrisma.payment.findFirst({ where: { stripePaymentIntentId: piId } });
    expect(payment?.status).toBe("PAID");
    const witness = await app.basePrisma.invoice.findUnique({ where: { id: witnessId } });
    expect(witness?.status).toBe("ISSUED");
  });
});
