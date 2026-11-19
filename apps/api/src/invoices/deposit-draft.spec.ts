import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e DEP-01 (D-02, D-04, D-05, D-19) — identité incomplète au moment du paiement : le Payment est PAID, la facture
// d'acompte reste un brouillon sans numéro, l'owner est prévenu une seule fois, puis l'émet par un clic.
// Postgres RÉEL, webhook signé HMAC local, FakeMailer (aucun SMTP, aucun réseau).

const WEBHOOK_SECRET = "whsec_test_secret_kessel_deposit";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const CREATE_ORG = "/api/auth/organization/create";
const DEPOSIT_CENTS = 12000;
const DOC = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] };

interface Scenario {
  orgId: string;
  ownerCookie: string;
  ownerEmail: string;
  projectId: string;
  contactEmail: string;
  clientOrgId: string | null;
}

interface ScenarioOptions {
  sellerComplete?: boolean;
  withClient?: boolean;
  contactEmail?: string;
}

describe("e2e brouillon de facture d'acompte, alerte de l'owner et émission par clic (real Postgres)", () => {
  let app: TestApp;
  let stripe: Stripe;

  const rnd = (): string => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  async function createOrg(cookie: string, name: string): Promise<string> {
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name, slug: `${name.toLowerCase()}-${rnd()}` }),
    });
    expect([200, 201]).toContain(res.status);
    const id = ((await res.json()) as { id: string }).id;
    await setActive(app, cookie, id);
    return id;
  }

  // Org réelle (owner Better Auth), client, contact, deal, projet signé (une ligne à 20 %, TTC 120.00).
  async function scenario(label: string, options: ScenarioOptions = {}): Promise<Scenario> {
    const owner = await signup(app, `${label}-owner`);
    const orgId = await createOrg(owner.cookie, label);
    if (options.sellerComplete !== false) await seedIssuableIdentity(app, orgId);
    const clientOrgId = options.withClient === false ? null : await createIssuableClient(app, orgId);
    const contactEmail = options.contactEmail ?? `contact+${rnd()}@client.test`;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client", email: contactEmail, clientOrgId },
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
    return {
      orgId,
      ownerCookie: owner.cookie,
      ownerEmail: owner.email,
      projectId: project.id,
      contactEmail,
      clientOrgId,
    };
  }

  async function payDeposit(sc: Scenario): Promise<{ paymentId: string; piId: string }> {
    const piId = `pi_draft_${rnd()}`;
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId: sc.orgId,
        projectId: sc.projectId,
        stripePaymentIntentId: piId,
        kind: "DEPOSIT",
        status: "PENDING",
        amountCents: DEPOSIT_CENTS,
        currency: "EUR",
      },
    });
    return { paymentId: payment.id, piId: payment.stripePaymentIntentId };
  }

  async function webhook(piId: string, orgId: string, created = Math.floor(Date.now() / 1000)): Promise<Response> {
    const payload = JSON.stringify({
      id: `evt_draft_${rnd()}`,
      type: "payment_intent.succeeded",
      created,
      data: { object: { id: piId, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  // Better Auth stocke les emails en minuscules.
  const mailsTo = (to: string) => app.fakeMailer.sent.filter((m) => m.to === to.toLowerCase());

  async function depositInvoices(paymentId: string) {
    return app.basePrisma.invoice.findMany({ where: { depositPaymentId: paymentId } });
  }

  beforeAll(async () => {
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    app = await bootTestApp({ disableThrottle: true });
  });

  afterAll(async () => {
    await app?.stop();
  });

  beforeEach(() => {
    app.fakeMailer.reset();
    app.fakeMailer.configured = true;
  });

  it("SIRET manquant : brouillon sans numéro, 200, un email à l'owner avec le champ et le lien du brouillon (D-02, D-04)", async () => {
    const sc = await scenario("DraftSiret");
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { siret: null } });
    const { paymentId, piId } = await payDeposit(sc);

    expect((await webhook(piId, sc.orgId)).status).toBe(200);

    expect((await app.basePrisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status).toBe("PAID");
    const drafts = await depositInvoices(paymentId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe("DRAFT");
    expect(drafts[0].invoiceNumber).toBeNull();
    const alerts = mailsTo(sc.ownerEmail);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain("SIRET de votre organisation");
    expect(alerts[0].text).toContain(`/invoices/${drafts[0].id}`);
    expect(alerts[0].html).toContain(`/invoices/${drafts[0].id}`);
    expect(mailsTo(sc.contactEmail)).toHaveLength(0);
  });

  it("deal sans client : le champ « Aucun client rattaché » figure dans l'alerte", async () => {
    const sc = await scenario("DraftNoClient", { withClient: false });
    const { piId } = await payDeposit(sc);

    expect((await webhook(piId, sc.orgId)).status).toBe(200);

    const alerts = mailsTo(sc.ownerEmail);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain("Aucun client rattaché");
  });

  it("rejeu du webhook après le brouillon : aucun second email, aucun second brouillon (D-04)", async () => {
    const sc = await scenario("DraftReplay", { sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);

    expect((await webhook(piId, sc.orgId)).status).toBe(200);
    expect((await webhook(piId, sc.orgId)).status).toBe(200);
    expect((await webhook(piId, sc.orgId)).status).toBe(200);

    expect(await depositInvoices(paymentId)).toHaveLength(1);
    expect(mailsTo(sc.ownerEmail)).toHaveLength(1);
  });

  it("10 livraisons parallèles d'un acompte à identité incomplète : un brouillon, une alerte", async () => {
    const sc = await scenario("DraftParallel", { sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);

    const responses = await Promise.all(Array.from({ length: 10 }, () => webhook(piId, sc.orgId)));

    expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await depositInvoices(paymentId)).toHaveLength(1);
    expect(mailsTo(sc.ownerEmail)).toHaveLength(1);
  });

  it("identité complétée puis webhook rejoué : le brouillon reste DRAFT, rien n'est émis (D-05)", async () => {
    const sc = await scenario("DraftComplete", { sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);
    expect((await webhook(piId, sc.orgId)).status).toBe(200);
    app.fakeMailer.reset();

    await seedIssuableIdentity(app, sc.orgId);
    expect((await webhook(piId, sc.orgId)).status).toBe(200);

    const drafts = await depositInvoices(paymentId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe("DRAFT");
    expect(drafts[0].invoiceNumber).toBeNull();
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("SMTP absent : webhook 200, brouillon créé, aucune alerte, aucune exception", async () => {
    const sc = await scenario("DraftNoSmtp", { sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);
    app.fakeMailer.configured = false;

    try {
      expect((await webhook(piId, sc.orgId)).status).toBe(200);
    } finally {
      app.fakeMailer.configured = true;
    }

    expect(await depositInvoices(paymentId)).toHaveLength(1);
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("échec du mailer : webhook 200, brouillon créé", async () => {
    const sc = await scenario("DraftMailFail", { sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);
    app.fakeMailer.failNext = true;

    try {
      expect((await webhook(piId, sc.orgId)).status).toBe(200);
    } finally {
      app.fakeMailer.failNext = false;
    }

    const drafts = await depositInvoices(paymentId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe("DRAFT");
  });

  // --- Plan 03-07 Task 2 : renvoi manuel ---

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it("renvoi manuel réussi d'un acompte en FAILED : statut SENT, date renseignée", async () => {
    const sc = await scenario("DraftResend");
    const { paymentId, piId } = await payDeposit(sc);
    app.fakeMailer.failNext = true;
    expect((await webhook(piId, sc.orgId)).status).toBe(200);
    const [invoice] = await depositInvoices(paymentId);
    expect(invoice.depositEmailStatus).toBe("FAILED");
    app.fakeMailer.reset();

    const res = await post(sc.ownerCookie, `/api/invoices/${invoice.id}/send`, { to: sc.contactEmail });

    expect(res.status).toBe(201);
    const after = (await depositInvoices(paymentId))[0];
    expect(after.depositEmailStatus).toBe("SENT");
    expect(after.depositEmailAt).not.toBeNull();
    expect(mailsTo(sc.contactEmail)).toHaveLength(1);
  });

  it("send sur une facture ordinaire : colonnes d'email d'acompte intactes", async () => {
    const sc = await scenario("DraftOrdinarySend");
    const created = await post(sc.ownerCookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      clientOrgId: sc.clientOrgId,
      freeLines: [{ sourceType: "FREE", description: "Conseil", quantity: "1", unitPrice: "50", vatRate: 0.2, position: 0 }],
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect((await post(sc.ownerCookie, `/api/invoices/${id}/issue`)).status).toBe(201);

    const res = await post(sc.ownerCookie, `/api/invoices/${id}/send`, { to: sc.contactEmail });

    expect(res.status).toBe(201);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    expect(row.depositEmailStatus).toBeNull();
    expect(row.depositEmailAt).toBeNull();
  });
});
