import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup as signupUser } from "../test-helpers/time-fixtures";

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
  let viewerCookie: string;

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
    const viewer = await signupUser(app, "inv-pay-viewer");
    await addMember(app, cookie, orgId, viewer.userId, "viewer");
    await setActive(app, viewer.cookie, orgId);
    viewerCookie = viewer.cookie;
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
  // ── Phase 6 (D-10/D-11/D-17/D-20) : lien de paiement public stable ─────────────────────────────

  interface PayLinkBody {
    clientSecret: string;
    paymentToken: string;
    url: string;
  }

  async function payLink(ck: string, invoiceId: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${invoiceId}/pay-link`, {
      method: "POST",
      headers: { cookie: ck },
    });
  }

  // Lecture publique SANS cookie.
  async function publicPayment(token: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/public/payments/${token}`);
  }

  async function creditNote(ck: string, invoiceId: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/invoices/${invoiceId}/credit-note`, {
      method: "POST",
      headers: { cookie: ck },
    });
  }

  it("D-10 : pay-link renvoie { clientSecret, paymentToken, url } avec url = origine + /pay/{token}", async () => {
    const invoiceId = await issueInvoice(cookie);
    const res = await payLink(cookie, invoiceId);
    expect(res.status).toBe(201);
    const body = (await res.json()) as PayLinkBody;
    expect(body.clientSecret).toBeTruthy();
    expect(body.paymentToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.url.endsWith(`/pay/${body.paymentToken}`)).toBe(true);
  });

  it("D-20 : deux appels successifs renvoient le même token et un seul Payment PENDING", async () => {
    const invoiceId = await issueInvoice(cookie);
    const first = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    const second = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    expect(second.paymentToken).toBe(first.paymentToken);
    const count = await app.basePrisma.payment.count({ where: { invoiceId, status: "PENDING" } });
    expect(count).toBe(1);
  });

  it("re-hash paresseux : Payment PENDING au hash legacy -> token dérivé renvoyé et hash mis à jour", async () => {
    const invoiceId = await issueInvoice(cookie);
    const first = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
    await app.basePrisma.payment.update({
      where: { id: payment.id },
      data: { paymentTokenHash: `legacy-${Math.random().toString(36).slice(2)}` },
    });

    const again = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    expect(again.paymentToken).toBe(first.paymentToken);
    expect((await publicPayment(again.paymentToken)).status).toBe(200);
  });

  it("D-19 : GET public sans cookie -> orgName, montant, invoice { number, dueDate }, alreadyPaid false, sans lignes ni client ni notes", async () => {
    const invoiceId = await issueInvoice(cookie);
    const { paymentToken } = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;

    const res = await publicPayment(paymentToken);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw) as {
      orgName: string;
      amountCents: number;
      currency: string;
      clientSecret: string | null;
      alreadyPaid: boolean;
      invoice: { number: string; dueDate: string | null } | null;
    };
    expect(body.orgName).toBeTruthy();
    expect(body.amountCents).toBe(12000);
    expect(body.currency).toBe("EUR");
    expect(body.alreadyPaid).toBe(false);
    expect(body.clientSecret).toBeTruthy();
    expect(body.invoice?.number).toMatch(/^FA-\d{4}-\d{4}$/);
    expect(body.invoice?.dueDate).toBeTruthy();
    expect(raw).not.toMatch(/"lines"|"clientOrg"|"notes"|"buyerSnapshot"/);
  });

  it("D-11 : après paiement le même lien renvoie alreadyPaid true sans clientSecret ; pay-link -> 400", async () => {
    const invoiceId = await issueInvoice(cookie);
    const { paymentToken } = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });

    const { payload, header } = buildSignedWebhookRequest(stripeInstance, payment.stripePaymentIntentId, orgId);
    expect((await postWebhook(payload, header)).status).toBe(200);

    const res = await publicPayment(paymentToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { alreadyPaid: boolean; clientSecret?: string | null };
    expect(body.alreadyPaid).toBe(true);
    expect(body.clientSecret ?? null).toBeNull();

    expect((await payLink(cookie, invoiceId)).status).toBe(400);
  });

  it("D-17 : facture avoirée -> page publique 404 avec l'ancien token, pay-link 400", async () => {
    const invoiceId = await issueInvoice(cookie);
    const { paymentToken } = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    expect((await publicPayment(paymentToken)).status).toBe(200);

    expect((await creditNote(cookie, invoiceId)).status).toBe(201);

    expect((await publicPayment(paymentToken)).status).toBe(404);
    expect((await payLink(cookie, invoiceId)).status).toBe(400);
  });

  it("D-17 : un avoir n'obtient jamais de lien de paiement -> 400", async () => {
    const invoiceId = await issueInvoice(cookie);
    const cnRes = await creditNote(cookie, invoiceId);
    expect(cnRes.status).toBe(201);
    const cn = (await cnRes.json()) as { id: string };
    expect((await payLink(cookie, cn.id)).status).toBe(400);
  });

  it("token garbage -> 404 ; viewer POST pay-link -> 403", async () => {
    expect((await publicPayment("garbage-token-inexistant")).status).toBe(404);
    const invoiceId = await issueInvoice(cookie);
    expect((await payLink(viewerCookie, invoiceId)).status).toBe(403);
  });
});

// ── Phase 6 (D-17, D-20) : concurrence du lien, annulation à l'avoir, webhook PAID gardé ─────────
describe("e2e pay-link — concurrence, annulation à l'avoir, paiement tardif (Postgres réel)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let cookie: string;
  let orgId: string;
  let clientId: string;
  let stripeInstance: Stripe;
  const createCalls: { metadata?: Record<string, string> }[] = [];
  const cancelCalls: string[] = [];
  let cancelShouldFail = false;
  const secretsSeen: string[] = [];

  beforeAll(async () => {
    stripeInstance = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    const stub = {
      paymentIntents: {
        // Latence artificielle : élargit la fenêtre de course entre deux demandes concurrentes.
        create: async (params: { metadata?: Record<string, string> }) => {
          createCalls.push(params);
          await new Promise((r) => setTimeout(r, 150));
          const id = `pi_conc_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          const secret = `${id}_secret`;
          secretsSeen.push(secret);
          return { id, client_secret: secret };
        },
        retrieve: async (id: string) => ({ id, client_secret: `${id}_secret` }),
        cancel: async (id: string) => {
          cancelCalls.push(id);
          if (cancelShouldFail) throw new Error("stripe down");
          return { id, status: "canceled" };
        },
      },
      webhooks: stripeInstance.webhooks,
    };
    app = await bootTestApp({ disableThrottle: true, stripeClient: stub });
    const owner = await signupUser(app, "inv-conc");
    cookie = owner.cookie;
    const createRes = await fetch(`${app.baseUrl}/api/auth/organization/create`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "InvConcOrg", slug: `invconc-${Date.now()}` }),
    });
    orgId = ((await createRes.json()) as { id: string }).id;
    await setActive(app, cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    clientId = await createIssuableClient(app, orgId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cancelShouldFail = false;
  });

  afterAll(async () => {
    await app?.stop();
  });

  async function issue(): Promise<string> {
    const draftRes = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ...DRAFT_BODY, clientOrgId: clientId }),
    });
    const draft = (await draftRes.json()) as { id: string };
    const issueRes = await fetch(`${app.baseUrl}/api/invoices/${draft.id}/issue`, {
      method: "POST",
      headers: { cookie },
    });
    expect(issueRes.status).toBe(201);
    return draft.id;
  }

  const link = (id: string) =>
    fetch(`${app.baseUrl}/api/invoices/${id}/pay-link`, { method: "POST", headers: { cookie } });
  const creditNote = (id: string) =>
    fetch(`${app.baseUrl}/api/invoices/${id}/credit-note`, { method: "POST", headers: { cookie } });

  function succeededWebhook(piId: string) {
    const payload = JSON.stringify({
      id: `evt_conc_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      type: "payment_intent.succeeded",
      data: { object: { id: piId, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    const header = stripeInstance.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  it("D-20 : deux pay-link simultanés -> même token, un seul Payment, un seul PaymentIntent", async () => {
    const invoiceId = await issue();
    const [a, b] = await Promise.all([link(invoiceId), link(invoiceId)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const ja = (await a.json()) as { paymentToken: string };
    const jb = (await b.json()) as { paymentToken: string };
    expect(ja.paymentToken).toBe(jb.paymentToken);

    expect(await app.basePrisma.payment.count({ where: { invoiceId } })).toBe(1);
    expect(createCalls.filter((c) => c.metadata?.invoiceId === invoiceId)).toHaveLength(1);
  });

  it("D-17 : l'avoir annule le PaymentIntent en attente et passe le Payment en FAILED", async () => {
    const invoiceId = await issue();
    expect((await link(invoiceId)).status).toBe(201);
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });

    expect((await creditNote(invoiceId)).status).toBe(201);

    expect(cancelCalls).toContain(payment.stripePaymentIntentId);
    const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("FAILED");
  });

  it("D-17 : cancel Stripe en échec -> avoir créé quand même, Payment FAILED, warn sans secret", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn");
    const invoiceId = await issue();
    const body = (await (await link(invoiceId)).json()) as { paymentToken: string };
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });

    cancelShouldFail = true;
    expect((await creditNote(invoiceId)).status).toBe(201);

    const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("FAILED");
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("non annulé");
    expect(logged).not.toContain(body.paymentToken);
    for (const secret of secretsSeen) expect(logged).not.toContain(secret);
  });

  it("D-17 : paiement capturé sur une facture déjà avoirée -> reste ISSUED, warn remboursement manuel", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn");
    const invoiceId = await issue();
    expect((await link(invoiceId)).status).toBe(201);
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
    const original = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });

    // Avoir inséré directement : simule la course (avoir commité entre l'émission du PI et la capture).
    await app.basePrisma.invoice.create({
      data: {
        orgId,
        docType: "CREDIT_NOTE",
        series: "AV",
        status: "ISSUED",
        invoiceNumber: `AV-9999-${Math.floor(Math.random() * 9000 + 1000)}`,
        correctedInvoiceId: invoiceId,
        clientOrgId: original.clientOrgId,
      },
    });

    expect((await succeededWebhook(payment.stripePaymentIntentId)).status).toBe(200);

    const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(after.status).toBe("ISSUED");
    expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).toContain("remboursement manuel");
  });

  it("régression : paiement capturé sur une facture non avoirée -> PAID", async () => {
    const invoiceId = await issue();
    expect((await link(invoiceId)).status).toBe(201);
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
    expect((await succeededWebhook(payment.stripePaymentIntentId)).status).toBe(200);
    const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(after.status).toBe("PAID");
  });
});
