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

const WEBHOOK_SECRET = "whsec_test_secret_nolvi_e2e";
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
  type = "payment_intent.succeeded",
) {
  const payload = JSON.stringify({
    id: eventId ?? `evt_inv_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    type,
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
  // Stub Stripe instrumenté : compte les create/cancel, latence artificielle pour élargir la fenêtre de course.
  const createCalls: { metadata?: Record<string, string> }[] = [];
  const cancelCalls: string[] = [];
  const secretsSeen: string[] = [];
  // Statut Stripe simulé par PaymentIntent id (absent = requires_payment_method, payable).
  const piStatus: Record<string, string> = {};
  let cancelShouldFail = false;

  async function signup(label: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${SIGNUP}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        acceptTerms: true,
        email: `${label}+${Date.now()}-${Math.random().toString(36).slice(2)}@nolvi.test`,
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
    stripeInstance = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    const stripeStub = {
      paymentIntents: {
        create: async (params: { metadata?: Record<string, string> }) => {
          createCalls.push(params);
          await new Promise((r) => setTimeout(r, 150));
          const id = `pi_inv_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          const secret = `${id}_secret`;
          secretsSeen.push(secret);
          return { id, client_secret: secret };
        },
        retrieve: async (id: string) => ({
          id,
          client_secret: `${id}_secret`,
          status: piStatus[id] ?? "requires_payment_method",
        }),
        cancel: async (id: string) => {
          cancelCalls.push(id);
          if (cancelShouldFail) throw new Error("stripe down");
          return { id, status: "canceled" };
        },
      },
      webhooks: stripeInstance.webhooks,
    };
    app = await bootTestApp({ disableThrottle: true, stripeClient: stripeStub });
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
    // WR-03 : un paiement de facture n'est pas un solde de projet.
    expect(payment?.kind).toBe("INVOICE");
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

    // WR-03 : le Payment reste INVOICE une fois capturé, et aucun solde n'est créé à sa suite.
    const payments = await app.basePrisma.payment.findMany({ where: { invoiceId } });
    expect(payments).toHaveLength(1);
    expect(payments[0]?.kind).toBe("INVOICE");
    expect(payments[0]?.status).toBe("PAID");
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

  it("D-05 : empreinte non re-dérivable -> jamais réécrite, ancien lien révoqué et nouveau lien émis", async () => {
    const invoiceId = await issueInvoice(cookie);
    const first = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
    const legacyHash = `legacy-${Math.random().toString(36).slice(2)}`;
    await app.basePrisma.payment.update({ where: { id: payment.id }, data: { paymentTokenHash: legacyHash } });

    const again = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
    expect(again.paymentToken).not.toBe(first.paymentToken);
    expect((await publicPayment(again.paymentToken)).status).toBe(200);
    const old = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(old.paymentTokenHash).toBe(legacyHash);
    expect(old.tokenRevokedAt).not.toBeNull();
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

  // ── D-17, D-20 : concurrence du lien, annulation à l'avoir, paiement tardif ───────────────────────
  // Describe imbriqué : réutilise l'app (un seul bootTestApp par fichier — le pool db est un singleton).
  describe("concurrence, annulation à l'avoir, paiement tardif", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      cancelShouldFail = false;
      for (const id of Object.keys(piStatus)) delete piStatus[id];
    });

    it("D-20 : deux pay-link simultanés -> même token, un seul Payment, un seul PaymentIntent", async () => {
      const invoiceId = await issueInvoice(cookie);
      const [a, b] = await Promise.all([payLink(cookie, invoiceId), payLink(cookie, invoiceId)]);
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      const ja = (await a.json()) as PayLinkBody;
      const jb = (await b.json()) as PayLinkBody;
      expect(ja.paymentToken).toBe(jb.paymentToken);

      expect(await app.basePrisma.payment.count({ where: { invoiceId } })).toBe(1);
      expect(createCalls.filter((c) => c.metadata?.invoiceId === invoiceId)).toHaveLength(1);
    });

    it("D-17 : l'avoir annule le PaymentIntent en attente et passe le Payment en FAILED", async () => {
      const invoiceId = await issueInvoice(cookie);
      expect((await payLink(cookie, invoiceId)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });

      expect((await creditNote(cookie, invoiceId)).status).toBe(201);

      expect(cancelCalls).toContain(payment.stripePaymentIntentId);
      const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.status).toBe("FAILED");
    });

    it("CR-02 : cancel Stripe en échec -> avoir créé quand même, Payment reste PENDING (pas FAILED), warn sans secret", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn");
      const invoiceId = await issueInvoice(cookie);
      const body = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });

      cancelShouldFail = true;
      expect((await creditNote(cookie, invoiceId)).status).toBe(201);

      // Annulation non confirmée : le PaymentIntent peut encore capturer -> le Payment n'est pas marqué FAILED.
      const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(after.status).toBe("PENDING");
      const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("non annulé");
      expect(logged).not.toContain(body.paymentToken);
      for (const secret of secretsSeen) expect(logged).not.toContain(secret);
    });

    it("CR-01 : décliné puis réussi sur le même PaymentIntent -> Payment PAID et facture PAID", async () => {
      const invoiceId = await issueInvoice(cookie);
      await payLink(cookie, invoiceId);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      const piId = payment.stripePaymentIntentId;

      const declined = buildSignedWebhookRequest(stripeInstance, piId, orgId, undefined, "payment_intent.payment_failed");
      expect((await postWebhook(declined.payload, declined.header)).status).toBe(200);
      const failed = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(failed.status).toBe("FAILED");

      // Retry carte sur le même PaymentIntent : le succès doit être enregistré.
      const captured = buildSignedWebhookRequest(stripeInstance, piId, orgId);
      expect((await postWebhook(captured.payload, captured.header)).status).toBe(200);

      const paid = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      expect(paid.status).toBe("PAID");
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("PAID");
    });

    it("CR-03 : markInvoicePaid échoue après commit du Payment -> 500, rejeu du même event -> facture PAID", async () => {
      const invoiceId = await issueInvoice(cookie);
      await payLink(cookie, invoiceId);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      const eventId = `evt_inv_retry_${Date.now()}`;
      const first = buildSignedWebhookRequest(stripeInstance, payment.stripePaymentIntentId, orgId, eventId);

      // Import dynamique : invoice-pay.service charge @nolvi/db (DATABASE_URL fixé par bootTestApp).
      const { InvoicePayService } = await import("./invoice-pay.service");
      vi.spyOn(InvoicePayService.prototype, "markInvoicePaid").mockRejectedValueOnce(new Error("db blip"));
      expect((await postWebhook(first.payload, first.header)).status).toBe(500);
      vi.restoreAllMocks();

      // Stripe rejoue le même event : le Payment est déjà PAID, la facture doit suivre.
      const replay = stripeInstance.webhooks.generateTestHeaderString({ payload: first.payload, secret: WEBHOOK_SECRET });
      expect((await postWebhook(first.payload, replay)).status).toBe(200);

      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(invoice.status).toBe("PAID");
    });

    it("WR-07 : avoir commité pendant la capture -> facture reste ISSUED (verrou sur la facture)", async () => {
      const invoiceId = await issueInvoice(cookie);
      await payLink(cookie, invoiceId);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      const original = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });

      // Transaction qui simule createCreditNote : verrou FOR UPDATE sur la facture, avoir inséré, commit retardé.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const creditNoteTx = app.basePrisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Invoice" WHERE "id" = ${invoiceId} FOR UPDATE`;
        await tx.invoice.create({
          data: {
            orgId,
            docType: "CREDIT_NOTE",
            series: "AV",
            status: "ISSUED",
            invoiceNumber: `AV-9998-${Math.floor(Math.random() * 9000 + 1000)}`,
            correctedInvoiceId: invoiceId,
            clientOrgId: original.clientOrgId,
          },
        });
        await gate;
      });
      await new Promise((r) => setTimeout(r, 200));

      const { payload, header } = buildSignedWebhookRequest(stripeInstance, payment.stripePaymentIntentId, orgId);
      const webhook = postWebhook(payload, header);
      await new Promise((r) => setTimeout(r, 300));
      release();
      await creditNoteTx;
      expect((await webhook).status).toBe(200);

      const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(after.status).toBe("ISSUED");
    });

    it("WR-10 : PaymentIntent annulé côté Stripe -> pay-link ne rend pas son secret et crée une nouvelle tentative", async () => {
      const invoiceId = await issueInvoice(cookie);
      const first = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      piStatus[payment.stripePaymentIntentId] = "canceled";

      const second = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
      expect(second.clientSecret).not.toBe(first.clientSecret);
      expect(second.paymentToken).not.toBe(first.paymentToken);
      // Le lien précédent (révoqué) ne doit plus exposer de formulaire de paiement : 410 « lien expiré » (D-03).
      expect((await publicPayment(first.paymentToken)).status).toBe(410);
    });

    it("WR-10 : PaymentIntent réussi côté Stripe, Payment encore PENDING -> lien public sans client_secret (404)", async () => {
      const invoiceId = await issueInvoice(cookie);
      const first = (await (await payLink(cookie, invoiceId)).json()) as PayLinkBody;
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      piStatus[payment.stripePaymentIntentId] = "succeeded";

      expect((await publicPayment(first.paymentToken)).status).toBe(404);
    });

    it("D-17 : paiement capturé sur une facture déjà avoirée -> reste ISSUED, remboursement automatique programmé (02-07)", async () => {
      const warn = vi.spyOn(Logger.prototype, "warn");
      const info = vi.spyOn(Logger.prototype, "log");
      const invoiceId = await issueInvoice(cookie);
      expect((await payLink(cookie, invoiceId)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      const original = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });

      // Avoir inséré directement : simule la course (avoir commité entre l'émission du PI et la capture).
      const creditNote = await app.basePrisma.invoice.create({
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

      const { payload, header } = buildSignedWebhookRequest(stripeInstance, payment.stripePaymentIntentId, orgId);
      expect((await postWebhook(payload, header)).status).toBe(200);

      const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(after.status).toBe("ISSUED");
      // 02-07, entrée C : l'argent encaissé après l'avoir devient une ligne de remboursement, plus un simple avertissement.
      expect(await app.basePrisma.refund.findUnique({ where: { creditNoteId: creditNote.id } })).toMatchObject({
        status: "QUEUED",
        paymentId: payment.id,
        invoiceId,
      });
      expect(info.mock.calls.map((c) => String(c[0])).join("\n")).toContain("remboursement automatique programmé");
      expect(warn.mock.calls.map((c) => String(c[0])).join("\n")).not.toContain("remboursement manuel");
    });

    it("régression : paiement capturé sur une facture non avoirée -> PAID", async () => {
      const invoiceId = await issueInvoice(cookie);
      expect((await payLink(cookie, invoiceId)).status).toBe(201);
      const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
      const { payload, header } = buildSignedWebhookRequest(stripeInstance, payment.stripePaymentIntentId, orgId);
      expect((await postWebhook(payload, header)).status).toBe(200);
      const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      expect(after.status).toBe("PAID");
    });
  });
});
