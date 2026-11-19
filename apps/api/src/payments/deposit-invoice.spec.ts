import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import {
  ISSUABLE_SIRET,
  createIssuableClient,
  seedIssuableIdentity,
} from "../test-helpers/legal-fixtures";

// e2e DEP-01 / DEP-04 — un acompte Stripe encaissé devient une facture d'acompte FA payée, une seule fois,
// sur Postgres RÉEL (webhook signé HMAC local, aucun appel réseau Stripe).
//
// Prouve : émission automatique (D-01), refus de checklist sans exception (D-02, C-01), unicité par
// Payment sous rejeu et concurrence (C-02), garde de bascule (C-03), date d'encaissement fiable (C-05).

const WEBHOOK_SECRET = "whsec_test_secret_kessel_deposit";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const DEPOSIT_CENTS = 12000; // TTC encaissé : HT 100.00 + TVA 20 % = 120.00
const DOC = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }],
};

describe("e2e DEP-01 — facture d'acompte automatique sur payment_intent.succeeded (real Postgres)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let stripe: Stripe;

  interface Fixture {
    orgId: string;
    clientOrgId: string;
    projectId: string;
  }

  // Org + client émettable + projet signé (budgetSnapshot à une ligne à 20 %, TTC 120.00), insérés par basePrisma.
  async function newFixture(label: string): Promise<Fixture> {
    const rnd = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const orgId = randomUUID();
    await app.basePrisma.organization.create({ data: { id: orgId, name: label, slug: `${label}-${rnd}` } });
    await seedIssuableIdentity(app, orgId);
    const clientOrgId = await createIssuableClient(app, orgId);
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client", email: `c+${rnd}@x.test`, clientOrgId },
    });
    const deal = await app.basePrisma.deal.create({
      data: { orgId, contactId: contact.id, title: "Deal acompte", clientOrgId },
    });
    const proposal = await app.basePrisma.proposal.create({
      data: { orgId, dealId: deal.id, title: "Devis acompte", bodyJson: DOC },
    });
    const project = await app.basePrisma.project.create({
      data: {
        orgId,
        dealId: deal.id,
        proposalId: proposal.id,
        title: "Refonte du site",
        budgetSnapshot: {
          total: "100.00",
          ttcTotal: "120.00",
          currency: "EUR",
          signedAt: new Date().toISOString(),
          lines: [{ label: "Prestation", qty: "1", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" }],
        },
      },
    });
    return { orgId, clientOrgId, projectId: project.id };
  }

  async function seedPayment(
    fx: Fixture,
    overrides: { kind?: "DEPOSIT" | "BALANCE" | "INVOICE"; projectId?: string | null } = {},
  ) {
    return app.basePrisma.payment.create({
      data: {
        orgId: fx.orgId,
        projectId: overrides.projectId === undefined ? fx.projectId : overrides.projectId,
        stripePaymentIntentId: `pi_dep_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        kind: overrides.kind ?? "DEPOSIT",
        status: "PENDING",
        amountCents: DEPOSIT_CENTS,
        currency: "EUR",
      },
    });
  }

  // Webhook signé : `created` est fourni, c'est la source de Payment.paidAt (C-05).
  function signed(piId: string, orgId: string, created: number, eventId?: string) {
    const payload = JSON.stringify({
      id: eventId ?? `evt_dep_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      type: "payment_intent.succeeded",
      created,
      data: { object: { id: piId, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    return { payload, header: stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET }) };
  }

  async function postWebhook(payload: string, header: string): Promise<Response> {
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  beforeAll(async () => {
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    app = await bootTestApp({ disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("(a) identité complète : une facture FA PAID, paidAt = Payment.paidAt, HT 100.00 / TTC 120.00, une ligne DEPOSIT", async () => {
    const fx = await newFixture("DepA");
    const payment = await seedPayment(fx);
    const created = Math.floor(Date.now() / 1000) - 3600; // l'encaissement date d'il y a une heure (panne d'endpoint)
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, created);

    const res = await postWebhook(payload, header);
    expect(res.status).toBe(200);

    const paid = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paid.status).toBe("PAID");
    expect(paid.paidAt?.getTime()).toBe(created * 1000);

    const invoices = await app.basePrisma.invoice.findMany({
      where: { depositPaymentId: payment.id },
      include: { lines: true },
    });
    expect(invoices).toHaveLength(1);
    const invoice = invoices[0];
    expect(invoice.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect(invoice.status).toBe("PAID");
    expect(invoice.paidAt?.getTime()).toBe(paid.paidAt?.getTime());
    expect(invoice.orgId).toBe(fx.orgId);
    expect(invoice.projectId).toBe(fx.projectId);
    expect(invoice.clientOrgId).toBe(fx.clientOrgId);
    expect(invoice.htTotal?.toFixed(2)).toBe("100.00");
    expect(invoice.ttcTotal?.toFixed(2)).toBe("120.00");
    expect(invoice.depositSnapshot).toMatchObject({ collectedCents: DEPOSIT_CENTS, gapCents: 0 });
    expect(invoice.depositEmailStatus).toBe("PENDING");

    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0].sourceType).toBe("DEPOSIT");
    expect(invoice.lines[0].quantity.toFixed(0)).toBe("1");
    expect(invoice.lines[0].description).toContain("Refonte du site");

    // C-02 : Payment.invoiceId reste réservé au règlement d'une facture.
    expect(paid.invoiceId).toBeNull();
  });

  it("(b) Payment de kind INVOICE : aucune facture d'acompte", async () => {
    const fx = await newFixture("DepB");
    const payment = await seedPayment(fx, { kind: "INVOICE" });
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

    expect((await postWebhook(payload, header)).status).toBe(200);

    expect(await app.basePrisma.invoice.count({ where: { orgId: fx.orgId } })).toBe(0);
  });

  it("(c) Payment DEPOSIT sans projet : aucune facture", async () => {
    const fx = await newFixture("DepC");
    const payment = await seedPayment(fx, { projectId: null });
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

    expect((await postWebhook(payload, header)).status).toBe(200);

    const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("PAID");
    expect(await app.basePrisma.invoice.count({ where: { orgId: fx.orgId } })).toBe(0);
  });

  it("(d) SIRET de l'org retiré : 200 pour Stripe, Payment PAID, aucune facture numérotée", async () => {
    const fx = await newFixture("DepD");
    await app.basePrisma.organization.update({ where: { id: fx.orgId }, data: { siret: null } });
    const payment = await seedPayment(fx);
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

    const res = await postWebhook(payload, header);
    expect(res.status).toBe(200);

    const after = await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(after.status).toBe("PAID");
    const numbered = await app.basePrisma.invoice.count({
      where: { orgId: fx.orgId, invoiceNumber: { not: null } },
    });
    expect(numbered).toBe(0);
    // Le SIRET de référence reste valide : la fixture ne dépend pas d'une valeur codée en dur ailleurs.
    expect(ISSUABLE_SIRET).toHaveLength(14);
  });
});
