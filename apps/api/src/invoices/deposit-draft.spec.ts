import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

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
  // Budget du projet illisible : le brouillon d'acompte naît au taux par défaut, marqué rateFallback (G-03-10).
  badBudget?: boolean;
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
          lines: [
            { label: "Prestation", qty: options.badBudget ? "abc" : "1", unitPrice: "100.00", lineTotal: "100.00", vatRate: "0.2" },
          ],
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

  it("sans APP_ORIGIN ni BETTER_AUTH_URL : l'alerte part sans lien relatif, texte conservé, un seul avertissement par processus (03 WR-04)", async () => {
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const savedOrigin = process.env.APP_ORIGIN;
    const savedAuthUrl = process.env.BETTER_AUTH_URL;
    try {
      const scenarios = [await scenario("DraftNoOriginA"), await scenario("DraftNoOriginB")];
      delete process.env.APP_ORIGIN;
      delete process.env.BETTER_AUTH_URL;
      for (const sc of scenarios) {
        await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { siret: null } });
        const { piId } = await payDeposit(sc);

        expect((await webhook(piId, sc.orgId)).status).toBe(200);

        const alerts = mailsTo(sc.ownerEmail);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].text).toContain("SIRET de votre organisation");
        expect(alerts[0].text).not.toContain("/invoices/");
        expect(alerts[0].html).not.toContain("/invoices/");
        expect(alerts[0].html).not.toContain("href");
      }
      const originWarnings = warnSpy.mock.calls
        .map((call) => call.map(String).join(" "))
        .filter((line) => line.includes("APP_ORIGIN"));
      expect(originWarnings).toHaveLength(1);
    } finally {
      if (savedOrigin === undefined) delete process.env.APP_ORIGIN;
      else process.env.APP_ORIGIN = savedOrigin;
      if (savedAuthUrl === undefined) delete process.env.BETTER_AUTH_URL;
      else process.env.BETTER_AUTH_URL = savedAuthUrl;
      warnSpy.mockRestore();
    }
  });

  it("vendeur NORMAL sans numéro de TVA (état hérité) : brouillon sans numéro, alerte de l'owner avec le champ (R5, WR-01)", async () => {
    const sc = await scenario("DraftVatNumber");
    // Test seulement : écriture directe, l'API refuse le régime NORMAL sans numéro de TVA.
    await app.basePrisma.organization.update({ where: { id: sc.orgId }, data: { vatRegime: "NORMAL", vatNumber: null } });
    const { paymentId, piId } = await payDeposit(sc);

    expect((await webhook(piId, sc.orgId)).status).toBe(200);

    const drafts = await depositInvoices(paymentId);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].status).toBe("DRAFT");
    expect(drafts[0].invoiceNumber).toBeNull();
    const alerts = mailsTo(sc.ownerEmail);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toContain("Numéro de TVA de votre organisation");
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

  // --- Plan 03-07 Task 3 : émission par clic du brouillon d'acompte (D-05, D-19) ---

  // Acompte encaissé il y a une heure avec identité vendeur incomplète : brouillon DRAFT prêt à émettre.
  async function draftReadyToIssue(label: string, options: ScenarioOptions = {}) {
    const sc = await scenario(label, { ...options, sellerComplete: false });
    const { paymentId, piId } = await payDeposit(sc);
    const created = Math.floor(Date.now() / 1000) - 3600;
    expect((await webhook(piId, sc.orgId, created)).status).toBe(200);
    const [draft] = await depositInvoices(paymentId);
    expect(draft.status).toBe("DRAFT");
    app.fakeMailer.reset();
    return { sc, draft, collectedAtMs: created * 1000 };
  }

  const patch = (cookie: string, path: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

  it("PATCH clientOrgId d'un brouillon d'acompte : le brouillon reste DRAFT, rien n'est émis (D-05)", async () => {
    const { sc, draft } = await draftReadyToIssue("ClickPatchClient", { withClient: false });
    const clientOrgId = await createIssuableClient(app, sc.orgId);

    const res = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { clientOrgId });

    expect(res.status).toBe(200);
    const after = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(after.clientOrgId).toBe(clientOrgId);
    expect(after.status).toBe("DRAFT");
    expect(after.invoiceNumber).toBeNull();
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("POST :id/issue par l'owner : 201, numéro FA, PAID à la date d'encaissement, un mail au contact (D-05, D-19)", async () => {
    const { sc, draft, collectedAtMs } = await draftReadyToIssue("ClickIssue");
    await seedIssuableIdentity(app, sc.orgId);

    const res = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

    expect(res.status).toBe(201);
    const body = (await res.json()) as { invoiceNumber: string; status: string; paidAt: string };
    expect(body.invoiceNumber).toMatch(/^FA-\d{4}-\d{4}$/);
    expect(body.status).toBe("PAID");
    expect(new Date(body.paidAt).getTime()).toBe(collectedAtMs);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.depositEmailStatus).toBe("SENT");
    const mails = mailsTo(sc.contactEmail);
    expect(mails).toHaveLength(1);
    expect(mails[0].attachments).toHaveLength(1);
  });

  it("POST :id/issue, contact sans email : émission conservée, statut NO_RECIPIENT", async () => {
    const { sc, draft } = await draftReadyToIssue("ClickNoRecipient", { contactEmail: " " });
    await seedIssuableIdentity(app, sc.orgId);

    const res = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

    expect(res.status).toBe(201);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id } });
    expect(row.status).toBe("PAID");
    expect(row.depositEmailStatus).toBe("NO_RECIPIENT");
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("POST :id/issue identité incomplète : 400 LEGAL_IDENTITY_INCOMPLETE, rien n'est envoyé", async () => {
    const { sc, draft } = await draftReadyToIssue("ClickIncomplete");

    const res = await post(sc.ownerCookie, `/api/invoices/${draft.id}/issue`);

    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("LEGAL_IDENTITY_INCOMPLETE");
    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  it("POST :id/issue par un membre non owner : 403", async () => {
    const { sc, draft } = await draftReadyToIssue("ClickMember");
    await seedIssuableIdentity(app, sc.orgId);
    const member = await signup(app, "click-member");
    await addMember(app, sc.ownerCookie, sc.orgId, member.userId, "member");
    await setActive(app, member.cookie, sc.orgId);

    const res = await post(member.cookie, `/api/invoices/${draft.id}/issue`);

    expect(res.status).toBe(403);
    expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id } })).status).toBe("DRAFT");
  });

  it("PATCH des lignes et DELETE du brouillon d'acompte : 403 DEPOSIT_DRAFT_LOCKED", async () => {
    const { sc, draft } = await draftReadyToIssue("ClickLocked");

    const edit = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, {
      freeLines: [{ sourceType: "FREE", description: "Forgée", quantity: "1", unitPrice: "1", vatRate: 0.2, position: 0 }],
    });
    const del = await fetch(`${app.baseUrl}/api/invoices/${draft.id}`, { method: "DELETE", headers: { cookie: sc.ownerCookie } });

    for (const res of [edit, del]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe("DEPOSIT_DRAFT_LOCKED");
    }
  });

  it("émission d'une facture ordinaire : aucun envoi automatique", async () => {
    const sc = await scenario("ClickOrdinary");
    const created = await post(sc.ownerCookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      clientOrgId: sc.clientOrgId,
      freeLines: [{ sourceType: "FREE", description: "Conseil", quantity: "1", unitPrice: "50", vatRate: 0.2, position: 0 }],
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    app.fakeMailer.reset();

    expect((await post(sc.ownerCookie, `/api/invoices/${id}/issue`)).status).toBe(201);

    expect(app.fakeMailer.sent).toHaveLength(0);
  });

  // --- Plan 03-26 (G-03-10) : correction du taux du seul brouillon d'acompte de repli ---

  async function fallbackDraft(label: string) {
    const sc = await scenario(label, { badBudget: true });
    const { paymentId, piId } = await payDeposit(sc);
    expect((await webhook(piId, sc.orgId)).status).toBe(200);
    const draft = await app.basePrisma.invoice.findFirstOrThrow({
      where: { depositPaymentId: paymentId },
      include: { lines: true },
    });
    expect(draft.depositSnapshot).toMatchObject({ rateFallback: true });
    return { sc, draft, lineId: draft.lines[0].id };
  }

  it("PATCH lineVatRates sur un brouillon de repli : 200, ligne recalculée à 10 % depuis l'encaissé, toujours DRAFT sans numéro", async () => {
    const { sc, draft, lineId } = await fallbackDraft("RateFix");

    const res = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { lineVatRates: [{ lineId, vatRate: 0.1 }] });

    expect(res.status).toBe(200);
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: draft.id }, include: { lines: true } });
    expect(row.status).toBe("DRAFT");
    expect(row.invoiceNumber).toBeNull();
    expect(row.lines).toHaveLength(1);
    expect(row.lines[0].description).toBe("Acompte sur Refonte du site (TVA 10 %)");
    expect(Number(row.lines[0].vatRate)).toBe(0.1);
    expect(row.lines[0].unitPrice.toString()).toBe("109.09");
    expect(row.depositSnapshot).toMatchObject({ collectedCents: DEPOSIT_CENTS, gapCents: 0, rateFallback: true });
    // Lecture de la fiche : la ligne recalculée est celle que le détail renvoie.
    const read = await fetch(`${app.baseUrl}/api/invoices/${draft.id}`, { headers: { cookie: sc.ownerCookie } });
    expect(read.status).toBe(200);
    const body = (await read.json()) as { lines: { unitPrice: string; vatRate: string }[] };
    expect(body.lines[0]).toMatchObject({ unitPrice: "109.09", vatRate: "0.1" });
  });

  it("PATCH lineVatRates sur un brouillon d'acompte ordinaire : 403 DEPOSIT_DRAFT_LOCKED, ligne intacte", async () => {
    const { sc, draft } = await draftReadyToIssue("RateOrdinary");
    const lines = await app.basePrisma.invoiceLine.findMany({ where: { invoiceId: draft.id } });

    const res = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, {
      lineVatRates: [{ lineId: lines[0].id, vatRate: 0.1 }],
    });

    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("DEPOSIT_DRAFT_LOCKED");
    const after = await app.basePrisma.invoiceLine.findMany({ where: { invoiceId: draft.id } });
    expect(Number(after[0].vatRate)).toBe(0.2);
  });

  it("brouillon de repli : freeLines et dueDate restent verrouillés (403), une entrée étrangère donne 400", async () => {
    const { sc, draft, lineId } = await fallbackDraft("RateOther");

    const free = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, {
      freeLines: [{ sourceType: "FREE", description: "Forgée", quantity: "1", unitPrice: "1", vatRate: 0.2, position: 0 }],
    });
    const due = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, { dueDate: "2035-01-01T00:00:00.000Z" });
    const foreign = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, {
      lineVatRates: [{ lineId: "00000000-0000-4000-8000-000000000000", vatRate: 0.1 }],
    });
    const twice = await patch(sc.ownerCookie, `/api/invoices/${draft.id}`, {
      lineVatRates: [
        { lineId, vatRate: 0.1 },
        { lineId, vatRate: 0.055 },
      ],
    });

    expect(free.status).toBe(403);
    expect(due.status).toBe(403);
    expect(foreign.status).toBe(400);
    expect(((await foreign.json()) as { message: string }).message).toBe("Taux de l'acompte invalide.");
    expect(twice.status).toBe(400);
  });
});
