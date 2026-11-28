import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { signup } from "../test-helpers/time-fixtures";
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
    contactEmail: string;
  }

  type BudgetLine = {
    label: string;
    qty: string;
    unitPrice: string;
    lineTotal: string;
    vatRate?: string;
  };
  interface FixtureOptions {
    lines?: BudgetLine[];
    ttcTotal?: string | null;
    vatRegime?: "FRANCHISE" | "NORMAL";
    contactEmail?: string;
  }
  const DEFAULT_LINES: BudgetLine[] = [
    { label: "Prestation", qty: "1", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" },
  ];

  // Org + client émettable + projet signé (budgetSnapshot à une ligne à 20 %, TTC 120.00 par défaut), insérés par basePrisma.
  async function newFixture(label: string, options: FixtureOptions = {}): Promise<Fixture> {
    const rnd = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const orgId = randomUUID();
    await app.basePrisma.organization.create({ data: { id: orgId, name: label, slug: `${label}-${rnd}` } });
    await seedIssuableIdentity(app, orgId);
    if (options.vatRegime) await app.basePrisma.organization.update({ where: { id: orgId }, data: { vatRegime: options.vatRegime } });
    const clientOrgId = await createIssuableClient(app, orgId);
    const contactEmail = options.contactEmail ?? `c+${rnd}@x.test`;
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
          ...(options.ttcTotal === null ? {} : { ttcTotal: options.ttcTotal ?? "120.00" }),
          currency: "EUR",
          signedAt: new Date().toISOString(),
          lines: options.lines ?? DEFAULT_LINES,
        },
      },
    });
    return { orgId, clientOrgId, projectId: project.id, contactEmail };
  }

  async function seedPayment(
    fx: Fixture,
    overrides: { kind?: "DEPOSIT" | "BALANCE" | "INVOICE"; projectId?: string | null; amountCents?: number } = {},
  ) {
    return app.basePrisma.payment.create({
      data: {
        orgId: fx.orgId,
        projectId: overrides.projectId === undefined ? fx.projectId : overrides.projectId,
        stripePaymentIntentId: `pi_dep_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        kind: overrides.kind ?? "DEPOSIT",
        status: "PENDING",
        amountCents: overrides.amountCents ?? DEPOSIT_CENTS,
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
    // G-03-10 : un acompte calculé sur le budget ne porte pas la clé de repli.
    expect(invoice.depositSnapshot).not.toHaveProperty("rateFallback");
    expect(invoice.depositEmailStatus).toBe("SENT");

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

  // Compteur FA de l'org pour l'année courante (Paris) : `last` = dernier numéro consommé.
  async function faCounter(orgId: string): Promise<number> {
    const row = await app.basePrisma.invoiceCounter.findFirst({ where: { orgId, series: "FA" } });
    return row?.last ?? 0;
  }

  it("(e) même event rejoué puis second event du même PaymentIntent : une facture, compteur inchangé (C-02)", async () => {
    const fx = await newFixture("DepE");
    const payment = await seedPayment(fx);
    const created = Math.floor(Date.now() / 1000);
    const first = signed(payment.stripePaymentIntentId, fx.orgId, created, `evt_dep_e_${Date.now()}`);

    expect((await postWebhook(first.payload, first.header)).status).toBe(200);
    const counterAfterFirst = await faCounter(fx.orgId);
    expect(counterAfterFirst).toBe(1);

    const replayHeader = stripe.webhooks.generateTestHeaderString({ payload: first.payload, secret: WEBHOOK_SECRET });
    expect((await postWebhook(first.payload, replayHeader)).status).toBe(200);
    const other = signed(payment.stripePaymentIntentId, fx.orgId, created);
    expect((await postWebhook(other.payload, other.header)).status).toBe(200);

    expect(await app.basePrisma.invoice.count({ where: { depositPaymentId: payment.id } })).toBe(1);
    expect(await faCounter(fx.orgId)).toBe(counterAfterFirst);
  });

  it("(f) 10 livraisons parallèles sur un nouveau Payment : une facture, un seul numéro consommé", async () => {
    const fx = await newFixture("DepF");
    const payment = await seedPayment(fx);
    const created = Math.floor(Date.now() / 1000);
    const requests = Array.from({ length: 10 }, () => {
      const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, created);
      return postWebhook(payload, header);
    });
    const responses = await Promise.all(requests);
    expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));

    const invoices = await app.basePrisma.invoice.findMany({ where: { depositPaymentId: payment.id } });
    expect(invoices).toHaveLength(1);
    expect(invoices[0].status).toBe("PAID");
    expect(await faCounter(fx.orgId)).toBe(1);
    const numbered = await app.basePrisma.invoice.findMany({
      where: { orgId: fx.orgId, invoiceNumber: { not: null } },
    });
    expect(numbered.map((i) => i.invoiceNumber)).toEqual([invoices[0].invoiceNumber]);
    expect(invoices[0].invoiceNumber).toMatch(/-0001$/);
  });

  it("(g) SIRET retiré : 200, Payment PAID, brouillon sans numéro rattaché au paiement (D-02, C-01)", async () => {
    const fx = await newFixture("DepG");
    await app.basePrisma.organization.update({ where: { id: fx.orgId }, data: { siret: null } });
    const payment = await seedPayment(fx);
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

    expect((await postWebhook(payload, header)).status).toBe(200);

    expect((await app.basePrisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("PAID");
    const drafts = await app.basePrisma.invoice.findMany({ where: { depositPaymentId: payment.id } });
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe("DRAFT");
    expect(drafts[0].invoiceNumber).toBeNull();
    expect(await faCounter(fx.orgId)).toBe(0);
  });

  it("(h) Payment PAID legacyUninvoiced et event rejoué : aucune facture (C-03)", async () => {
    const fx = await newFixture("DepH");
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId: fx.orgId,
        projectId: fx.projectId,
        stripePaymentIntentId: `pi_dep_legacy_${Date.now()}`,
        kind: "DEPOSIT",
        status: "PAID",
        paidAt: new Date(Date.now() - 86_400_000),
        legacyUninvoiced: true,
        amountCents: DEPOSIT_CENTS,
        currency: "EUR",
      },
    });
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

    expect((await postWebhook(payload, header)).status).toBe(200);

    expect(await app.basePrisma.invoice.count({ where: { orgId: fx.orgId } })).toBe(0);
    expect(await faCounter(fx.orgId)).toBe(0);
  });

  it("(i) deux émissions simultanées du même brouillon : un seul numéro consommé (verrou de ligne)", async () => {
    const fx = await newFixture("DepI");
    const draft = await app.basePrisma.invoice.create({
      data: {
        orgId: fx.orgId,
        clientOrgId: fx.clientOrgId,
        status: "DRAFT",
        lines: { create: [{ description: "Prestation", quantity: "1", unitPrice: "100.00", vatRate: "0.2", position: 0 }] },
      },
    });
    const { InvoiceIssueService } = await import("@kessel/invoicing");
    const issuer = new InvoiceIssueService();

    const results = await Promise.allSettled([issuer.issueInvoice(fx.orgId, draft.id), issuer.issueInvoice(fx.orgId, draft.id)]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await faCounter(fx.orgId)).toBe(1);
  });

  // --- Plan 03-07 Task 1 : multi-taux, écart D-23, régimes, repli ---

  const TWO_RATES: BudgetLine[] = [
    { label: "Design", qty: "1", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" },
    { label: "Livre", qty: "1", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.055" },
  ];

  // Encaisse et attend la fin du webhook ; retourne la facture d'acompte avec ses lignes (ordre de position).
  async function collectAndLoad(fx: Fixture, amountCents: number) {
    const payment = await seedPayment(fx, { amountCents });
    const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));
    expect((await postWebhook(payload, header)).status).toBe(200);
    const invoice = await app.basePrisma.invoice.findFirstOrThrow({
      where: { depositPaymentId: payment.id },
      include: { lines: { orderBy: { position: "asc" } } },
    });
    return { payment, invoice };
  }

  it("(j) budget à deux taux : deux lignes DEPOSIT, TTC à 1 centime de l'encaissé, écart tracé (D-23)", async () => {
    const fx = await newFixture("DepJ", { lines: TWO_RATES, ttcTotal: "225.50" });
    const { invoice } = await collectAndLoad(fx, 9995);

    expect(invoice.lines.map((l) => l.description)).toEqual([
      "Acompte sur Refonte du site (TVA 5,5 %)",
      "Acompte sur Refonte du site (TVA 20 %)",
    ]);
    expect(invoice.lines.map((l) => l.sourceType)).toEqual(["DEPOSIT", "DEPOSIT"]);
    expect(invoice.lines.map((l) => Number(l.vatRate))).toEqual([0.055, 0.2]);
    const ttcCents = Math.round(Number(invoice.ttcTotal) * 100);
    expect(Math.abs(ttcCents - 9995)).toBeLessThanOrEqual(1);
    expect(invoice.depositSnapshot).toMatchObject({ collectedCents: 9995, gapCents: ttcCents - 9995 });
    expect(ttcCents - 9995).toBe(-1);
    expect(invoice.status).toBe("PAID");
  });

  it("(k) franchise en base de TVA : une ligne au taux 0, libellé sans suffixe de TVA", async () => {
    const fx = await newFixture("DepK", { vatRegime: "FRANCHISE" });
    const { invoice } = await collectAndLoad(fx, DEPOSIT_CENTS);

    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0].description).toBe("Acompte sur Refonte du site");
    expect(Number(invoice.lines[0].vatRate)).toBe(0);
    expect(invoice.ttcTotal?.toFixed(2)).toBe("120.00");
    expect(invoice.depositSnapshot).toMatchObject({ gapCents: 0 });
  });

  it("(l) budget sans ligne : taux par défaut de l'org (20 %)", async () => {
    const fx = await newFixture("DepL", { lines: [], ttcTotal: "120.00" });
    const { invoice } = await collectAndLoad(fx, DEPOSIT_CENTS);

    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0].description).toBe("Acompte sur Refonte du site (TVA 20 %)");
    expect(invoice.htTotal?.toFixed(2)).toBe("100.00");
    expect(invoice.ttcTotal?.toFixed(2)).toBe("120.00");
  });

  it("(l2) organisation en anglais : libellé « Deposit for … (VAT 20%) » créé dans sa langue (I18N-01)", async () => {
    const fx = await newFixture("DepL2", { lines: [], ttcTotal: "120.00" });
    await app.basePrisma.organization.update({ where: { id: fx.orgId }, data: { defaultLocale: "en" } });
    const { invoice } = await collectAndLoad(fx, DEPOSIT_CENTS);

    expect(invoice.lines).toHaveLength(1);
    expect(invoice.lines[0].description).toBe("Deposit for Refonte du site (VAT 20%)");
  });

  it("(m) snapshot sans ttcTotal sur un acompte récent : l'encaissé est traité comme TTC", async () => {
    const fx = await newFixture("DepM", { ttcTotal: null });
    const { invoice } = await collectAndLoad(fx, DEPOSIT_CENTS);

    expect(invoice.htTotal?.toFixed(2)).toBe("100.00");
    expect(invoice.ttcTotal?.toFixed(2)).toBe("120.00");
    expect(invoice.depositSnapshot).toMatchObject({ gapCents: 0 });
  });

  // --- Plan 03-07 Task 2 : documents et email automatiques après émission, statut persisté (D-19, C-01) ---

  const DELIVERY_CLAIM_AGE_MS = 11 * 60_000; // plus que DEPOSIT_DELIVERY_CLAIM_MS (10 min)

  beforeEach(() => {
    app.fakeMailer.reset();
    app.fakeMailer.configured = true;
  });

  const mailsTo = (to: string) => app.fakeMailer.sent.filter((m) => m.to === to);

  // Owner Better Auth de l'org du fixture : destinataire de l'alerte d'acompte (D-04). Email en minuscules.
  async function seedOwner(orgId: string, label: string): Promise<string> {
    const owner = await signup(app, label);
    await app.basePrisma.$executeRaw`
      INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
      VALUES (${`member-owner-${randomUUID()}`}, ${orgId}, ${owner.userId}, 'owner', NOW())
    `;
    return owner.email.toLowerCase();
  }

  const draftAlerts = () => app.fakeMailer.sent.filter((m) => m.meta?.kind === "deposit-draft-alert");

  async function pay(fx: Fixture) {
    const payment = await seedPayment(fx);
    const replay = () => {
      const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));
      return postWebhook(payload, header);
    };
    return { payment, replay };
  }

  const loadDeposit = (paymentId: string) =>
    app.basePrisma.invoice.findFirstOrThrow({ where: { depositPaymentId: paymentId } });

  it("(n) identité complète : PDF et Factur-X tentés, un mail au contact du deal avec le PDF joint, statut SENT", async () => {
    const fx = await newFixture("DepN");
    const { payment, replay } = await pay(fx);

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.status).toBe("PAID");
    expect(["DONE", "FAILED"]).toContain(invoice.facturxStatus);
    expect(invoice.depositEmailStatus).toBe("SENT");
    expect(invoice.depositEmailAt).not.toBeNull();
    const mails = mailsTo(fx.contactEmail);
    expect(mails).toHaveLength(1);
    expect(mails[0].meta).toMatchObject({ kind: "invoice", resourceId: invoice.id });
    expect(mails[0].attachments).toHaveLength(1);
    expect(mails[0].attachments?.[0].contentType).toBe("application/pdf");
    expect(mails[0].attachments?.[0].filename).toBe(`${invoice.invoiceNumber}.pdf`);
    expect(mails[0].attachments?.[0].content.subarray(0, 4).toString()).toBe("%PDF");
    // Facture déjà payée : le mail ne réclame aucune échéance.
    expect(mails[0].text).not.toContain("à régler avant");
    // G-03-6 : le texte dit que l'acompte est déjà réglé.
    expect(mails[0].subject).toBe(`Facture d'acompte ${invoice.invoiceNumber} de DepN`);
    expect(mails[0].text).toContain("Aucun paiement n'est attendu.");
  });

  it("(o) mailer en échec : 200, facture PAID, statut FAILED sans message brut", async () => {
    const fx = await newFixture("DepO");
    const { payment, replay } = await pay(fx);
    app.fakeMailer.failNext = true;

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.status).toBe("PAID");
    expect(invoice.depositEmailStatus).toBe("FAILED");
    expect(mailsTo(fx.contactEmail)).toHaveLength(0);
  });

  it("(o2) génération du document en échec avant l'envoi : 200, facture PAID, statut FAILED daté, aucun mail, log sans message brut (03 WR-02)", async () => {
    const { InvoiceFinalizationService } = await import("../invoices/invoice-finalization.service");
    const finalization = app._nestApp.get(InvoiceFinalizationService) as InstanceType<typeof InvoiceFinalizationService>;
    const completeSpy = vi
      .spyOn(finalization, "completeIssued")
      .mockRejectedValueOnce(new TypeError("détail confidentiel du document"));
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    try {
      const fx = await newFixture("DepO2");
      const { payment, replay } = await pay(fx);

      expect((await replay()).status).toBe(200);

      const invoice = await loadDeposit(payment.id);
      expect(completeSpy).toHaveBeenCalledTimes(1);
      expect(invoice.status).toBe("PAID");
      expect(invoice.depositEmailStatus).toBe("FAILED");
      expect(invoice.depositEmailAt).not.toBeNull();
      expect(mailsTo(fx.contactEmail)).toHaveLength(0);
      const logged = warnSpy.mock.calls.map((call) => call.map(String).join(" "));
      const failureLog = logged.find((line) => line.includes(invoice.id) && line.includes("TypeError"));
      expect(failureLog).toBeDefined();
      expect(failureLog).not.toContain("confidentiel");
      expect(failureLog).not.toContain(fx.contactEmail);
    } finally {
      completeSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it("(p) SMTP non configuré : émission conservée, statut NO_SMTP", async () => {
    const fx = await newFixture("DepP");
    const { payment, replay } = await pay(fx);
    app.fakeMailer.configured = false;

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.status).toBe("PAID");
    expect(invoice.depositEmailStatus).toBe("NO_SMTP");
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("(q) contact sans email : statut NO_RECIPIENT, aucun envoi", async () => {
    const fx = await newFixture("DepQ", { contactEmail: " " });
    const { payment, replay } = await pay(fx);

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.status).toBe("PAID");
    expect(invoice.depositEmailStatus).toBe("NO_RECIPIENT");
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("(r) 10 livraisons parallèles : un seul mail au contact", async () => {
    const fx = await newFixture("DepR");
    const { payment, replay } = await pay(fx);

    const responses = await Promise.all(Array.from({ length: 10 }, () => replay()));

    expect(responses.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await app.basePrisma.invoice.count({ where: { depositPaymentId: payment.id } })).toBe(1);
    expect(mailsTo(fx.contactEmail)).toHaveLength(1);
    expect((await loadDeposit(payment.id)).depositEmailStatus).toBe("SENT");
  });

  it("(s) PENDING réservé depuis plus de 10 minutes : la livraison est reprise ; réservation récente ou SENT : aucun mail", async () => {
    const fx = await newFixture("DepS");
    const { payment, replay } = await pay(fx);
    expect((await replay()).status).toBe(200);
    const invoice = await loadDeposit(payment.id);
    app.fakeMailer.reset();

    // SENT puis rejeu : rien.
    expect((await replay()).status).toBe(200);
    expect(app.fakeMailer.sent).toHaveLength(0);

    // Crash simulé pendant la livraison : PENDING, réservation encore fraîche -> un autre worker travaille.
    await app.basePrisma.invoice.update({
      where: { id: invoice.id },
      data: { depositEmailStatus: "PENDING", depositEmailAt: new Date() },
    });
    expect((await replay()).status).toBe(200);
    expect(app.fakeMailer.sent).toHaveLength(0);

    // Réservation périmée : reprise.
    await app.basePrisma.invoice.update({
      where: { id: invoice.id },
      data: { depositEmailStatus: "PENDING", depositEmailAt: new Date(Date.now() - DELIVERY_CLAIM_AGE_MS) },
    });
    expect((await replay()).status).toBe(200);
    expect(mailsTo(fx.contactEmail)).toHaveLength(1);
    expect((await loadDeposit(payment.id)).depositEmailStatus).toBe("SENT");
  });

  // --- Plan 03-18 : budget illisible et sorties sans facture tracées (WR-01) ---

  // Espionne Logger.prototype.error ; retourne les messages consignés. Restauré par vi.restoreAllMocks.
  function spyLoggerError(): () => string[] {
    const spy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    return () => spy.mock.calls.map((call) => call.map(String).join(" "));
  }

  it("(t) budget illisible : 200, brouillon de facture d'acompte au taux de l'org marqué rateFallback, jamais émis, une alerte à l'owner, log sans le contenu du budget", async () => {
    const errors = spyLoggerError();
    try {
      const badLines = [{ label: "Prestation", qty: "abc", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" }];
      const fx = await newFixture("DepT", { lines: badLines });
      const ownerEmail = await seedOwner(fx.orgId, "DepT-owner");
      const { payment, replay } = await pay(fx);

      expect((await replay()).status).toBe(200);

      const invoices = await app.basePrisma.invoice.findMany({
        where: { depositPaymentId: payment.id },
        include: { lines: true },
      });
      expect(invoices).toHaveLength(1);
      expect(invoices[0].status).toBe("DRAFT");
      expect(invoices[0].invoiceNumber).toBeNull();
      expect(invoices[0].lines).toHaveLength(1);
      expect(invoices[0].lines[0].sourceType).toBe("DEPOSIT");
      expect(invoices[0].lines[0].description).toBe("Acompte sur Refonte du site (TVA 20 %)");
      expect(Number(invoices[0].lines[0].vatRate)).toBe(0.2);
      // G-03-10 : le taux deviné est marqué en base et lisible par la lecture de la facture.
      expect(invoices[0].depositSnapshot).toMatchObject({ rateFallback: true });
      // Import différé : le module lit DATABASE_URL, posée par bootTestApp.
      const { InvoicesReadService } = await import("../invoices/invoices-read.service");
      const read = await app._nestApp.get(InvoicesReadService).getForOrg(fx.orgId, invoices[0].id);
      expect(read?.depositSnapshot).toMatchObject({ rateFallback: true });
      // Aucun mail de facture ; une seule alerte à l'owner, avec l'objet du taux.
      expect(app.fakeMailer.sent.filter((m) => m.meta?.kind === "invoice")).toHaveLength(0);
      const alerts = draftAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0].to).toBe(ownerEmail);
      expect(alerts[0].subject).toBe("Acompte encaissé : vérifiez le taux de TVA de sa facture");
      expect(alerts[0].text).toContain("taux par défaut de votre organisation (20 %)");
      expect(errors().some((line) => line.includes(payment.id))).toBe(true);
      expect(errors().some((line) => line.includes("abc"))).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("(t2) budget illisible ET identité incomplète : une seule alerte, celle de l'identité, avec le paragraphe du taux", async () => {
    const badLines = [{ label: "Prestation", qty: "abc", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" }];
    const fx = await newFixture("DepT2", { lines: badLines });
    await app.basePrisma.organization.update({ where: { id: fx.orgId }, data: { siret: null } });
    const ownerEmail = await seedOwner(fx.orgId, "DepT2-owner");
    const { payment, replay } = await pay(fx);

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.status).toBe("DRAFT");
    expect(invoice.depositSnapshot).toMatchObject({ rateFallback: true });
    const alerts = draftAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].to).toBe(ownerEmail);
    expect(alerts[0].subject).toBe("Acompte encaissé : une facture attend vos informations");
    expect(alerts[0].text).toContain("SIRET de votre organisation");
    expect(alerts[0].text).toContain("La TVA a aussi été calculée");
  });

  it("(t3) rejeu du webhook sur un brouillon de repli : aucune nouvelle alerte (D-04)", async () => {
    const badLines = [{ label: "Prestation", qty: "abc", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" }];
    const fx = await newFixture("DepT3", { lines: badLines });
    await seedOwner(fx.orgId, "DepT3-owner");
    const { payment, replay } = await pay(fx);
    expect((await replay()).status).toBe(200);
    expect(draftAlerts()).toHaveLength(1);

    expect((await replay()).status).toBe(200);
    expect((await replay()).status).toBe(200);

    expect(draftAlerts()).toHaveLength(1);
    expect(await app.basePrisma.invoice.count({ where: { depositPaymentId: payment.id } })).toBe(1);
  });

  it("(t4) WR-09 : budget illisible en FRANCHISE, taux de 0 % non deviné : facture émise d'office, ni repli ni alerte", async () => {
    const badLines = [{ label: "Prestation", qty: "abc", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" }];
    const fx = await newFixture("DepT4", { lines: badLines, vatRegime: "FRANCHISE" });
    await seedOwner(fx.orgId, "DepT4-owner");
    const { payment, replay } = await pay(fx);

    expect((await replay()).status).toBe(200);

    const invoice = await loadDeposit(payment.id);
    expect(invoice.invoiceNumber).not.toBeNull();
    expect(invoice.status).toBe("PAID");
    expect(invoice.depositSnapshot).not.toHaveProperty("rateFallback");
    expect(draftAlerts()).toHaveLength(0);
  });

  it("(u) paiement de 0 centime : 200, aucune facture d'acompte, log d'erreur citant l'id du paiement", async () => {
    const errors = spyLoggerError();
    try {
      const fx = await newFixture("DepU");
      const payment = await seedPayment(fx, { amountCents: 0 });
      const { payload, header } = signed(payment.stripePaymentIntentId, fx.orgId, Math.floor(Date.now() / 1000));

      expect((await postWebhook(payload, header)).status).toBe(200);

      expect(await app.basePrisma.invoice.count({ where: { depositPaymentId: payment.id } })).toBe(0);
      expect(errors().some((line) => line.includes(payment.id))).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("(v) projet d'une autre organisation : 200, aucune facture, log d'erreur sans identifiant ni titre de l'autre org", async () => {
    const errors = spyLoggerError();
    try {
      const fxA = await newFixture("DepVa");
      const fxB = await newFixture("DepVb");
      const payment = await seedPayment(fxA, { projectId: fxB.projectId });
      const { payload, header } = signed(payment.stripePaymentIntentId, fxA.orgId, Math.floor(Date.now() / 1000));

      expect((await postWebhook(payload, header)).status).toBe(200);

      expect(await app.basePrisma.invoice.count({ where: { depositPaymentId: payment.id } })).toBe(0);
      expect(errors().some((line) => line.includes(payment.id))).toBe(true);
      const leaked = errors().filter((line) => line.includes(fxB.orgId) || line.includes(fxB.projectId));
      expect(leaked).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
