import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { parisToday } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de la notice d'encaissement (212) créée à l'encaissement (EINV-04, D-01, D-02) : Postgres réel, faux adaptateur,
// aucun appel réseau. Prouve que la notice naît dans la même transaction que le passage PAYÉ, une seule fois, et
// que le rattrapage crée celle qu'un crochet aurait manquée.

const WEBHOOK_SECRET = "whsec_test_secret_kessel_collection_notice";
process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;

const CREATE_ORG = "/api/auth/organization/create";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const DELIVERY = { street: "3 rue du Dépôt", postalCode: "13001", city: "Marseille", country: "fr" };

interface TestOrg {
  orgId: string;
  cookie: string;
}

// Import dynamique après le boot : ces modules tirent @kessel/auth, qui exige DATABASE_URL à l'import.
type NoticeCtor = typeof import("./collection-notice.service").CollectionNoticeService;
type ReconcileJobCtor = typeof import("./transmission-reconcile.job").TransmissionReconcileJob;
type PayServiceCtor = typeof import("../invoices/invoice-pay.service").InvoicePayService;

describe("notice d'encaissement : naissance à l'encaissement (real Postgres)", () => {
  let app: TestApp;
  let stripe: Stripe;
  let NoticeService: NoticeCtor;
  let ReconcileJob: ReconcileJobCtor;
  let PayService: PayServiceCtor;

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  async function newOrg(label: string): Promise<TestOrg> {
    const owner = await signup(app, label);
    const res = await post(owner.cookie, CREATE_ORG, {
      name: label,
      slug: `${label.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    expect([200, 201]).toContain(res.status);
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    return { orgId, cookie: owner.cookie };
  }

  async function connect(orgId: string): Promise<void> {
    await app.basePrisma.eInvoiceConnection.create({
      data: { orgId, status: "ACTIVE", activatedAt: new Date(Date.now() - 60_000) },
    });
  }

  // Brouillon puis émission : renvoie l'id de la facture émise. goods = catégorie GOODS (livraison de biens).
  async function issuedInvoice(org: TestOrg, clientOrgId: string, goods = false): Promise<string> {
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId,
    });
    expect(draft.status).toBe(201);
    const id = ((await draft.json()) as { id: string }).id;
    if (goods) {
      const patch = await fetch(`${app.baseUrl}/api/invoices/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: org.cookie },
        body: JSON.stringify({ operationCategory: "GOODS", deliveryAddress: DELIVERY }),
      });
      expect(patch.status).toBe(200);
    }
    expect((await post(org.cookie, `/api/invoices/${id}/issue`)).status).toBe(201);
    return id;
  }

  const markPaid = (org: TestOrg, invoiceId: string): Promise<Response> =>
    post(org.cookie, `/api/invoices/${invoiceId}/mark-paid`, { method: "TRANSFER" });

  const transmissionOf = (invoiceId: string) =>
    app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId }, include: { events: true } });

  const noticesOf = (invoiceId: string) => app.basePrisma.invoiceCollectionNotice.findMany({ where: { invoiceId } });

  const eventKinds = async (invoiceId: string, kind: string): Promise<number> =>
    (await transmissionOf(invoiceId)).events.filter((e) => e.kind === kind).length;

  async function deposit(invoiceId: string): Promise<void> {
    const row = await transmissionOf(invoiceId);
    await app.basePrisma.invoiceTransmission.update({
      where: { id: row.id },
      data: { status: "DEPOSITED", paInvoiceId: `pa-${invoiceId}` },
    });
  }

  // Webhook Stripe signé (payment_intent.succeeded) ; eventId fixe pour simuler un rejeu du même événement.
  async function postWebhook(piId: string, orgId: string, eventId: string): Promise<Response> {
    const payload = JSON.stringify({
      id: eventId,
      type: "payment_intent.succeeded",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: piId, object: "payment_intent", status: "succeeded", metadata: { orgId } } },
    });
    const header = stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
  }

  async function paymentIntentOf(org: TestOrg, invoiceId: string): Promise<string> {
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/pay-link`)).status).toBe(201);
    const payment = await app.basePrisma.payment.findFirstOrThrow({ where: { invoiceId } });
    return payment.stripePaymentIntentId;
  }

  // Facture d'acompte 386 née du webhook Stripe signé (parcours existant : createDeposit puis issueWithinTx).
  async function depositInvoice(org: TestOrg, clientOrgId: string): Promise<string> {
    const { orgId } = org;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client", email: `c+${Date.now()}@x.test`, clientOrgId },
    });
    const deal = await app.basePrisma.deal.create({
      data: { orgId, contactId: contact.id, title: "Deal acompte", clientOrgId },
    });
    const proposal = await app.basePrisma.proposal.create({
      data: {
        orgId,
        dealId: deal.id,
        title: "Devis acompte",
        bodyJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Offre." }] }] },
      },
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
    const payment = await app.basePrisma.payment.create({
      data: {
        orgId,
        projectId: project.id,
        stripePaymentIntentId: `pi_notice_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        kind: "DEPOSIT",
        status: "PENDING",
        amountCents: 12000,
        currency: "EUR",
      },
    });
    const res = await postWebhook(payment.stripePaymentIntentId, orgId, `evt_notice_dep_${Date.now()}`);
    expect(res.status).toBe(200);
    const found = await app.basePrisma.invoice.findFirstOrThrow({ where: { orgId, depositPaymentId: payment.id } });
    return found.id;
  }

  beforeAll(async () => {
    stripe = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod");
    const stripeStub = {
      paymentIntents: {
        create: async () => {
          const id = `pi_notice_${Date.now()}_${Math.random().toString(36).slice(2)}`;
          return { id, client_secret: `${id}_secret` };
        },
        retrieve: async (id: string) => ({ id, client_secret: `${id}_secret`, status: "requires_payment_method" }),
        cancel: async (id: string) => ({ id, status: "canceled" }),
      },
      webhooks: stripe.webhooks,
    };
    app = await bootTestApp({
      disableThrottle: true,
      stripeClient: stripeStub,
      paPort: new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } }),
    });
    ({ CollectionNoticeService: NoticeService } = await import("./collection-notice.service"));
    ({ TransmissionReconcileJob: ReconcileJob } = await import("./transmission-reconcile.job"));
    ({ InvoicePayService: PayService } = await import("../invoices/invoice-pay.service"));
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : l'owner marque payée une facture déposée, sa notice est QUEUED dans la même transaction", async () => {
    const org = await newOrg("NoticeTracer");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await deposit(invoiceId);
    const before = await transmissionOf(invoiceId);
    expect(await noticesOf(invoiceId)).toHaveLength(0);

    const res = await markPaid(org, invoiceId);

    expect(res.status).toBe(200);
    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      orgId: org.orgId,
      transmissionId: before.id,
      status: "QUEUED",
      paidOn: parisToday(new Date()),
      lastErrorCode: null,
    });
    expect(notices[0].nextAttemptAt).not.toBeNull();
    expect(notices[0].reportedData).toEqual([{ vatRatePercent: expect.any(String), amount: "120.00" }]);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
  });

  it("Stripe : payment_intent.succeeded sur une facture transmise crée une notice QUEUED", async () => {
    const org = await newOrg("NoticeStripe");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const piId = await paymentIntentOf(org, invoiceId);

    const res = await postWebhook(piId, org.orgId, `evt_notice_${Date.now()}_a`);

    expect(res.status).toBe(200);
    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ status: "QUEUED", paidOn: parisToday(new Date()) });
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
  });

  it("rejeu du webhook : exactement une notice et un événement COLLECTION_QUEUED", async () => {
    const org = await newOrg("NoticeReplay");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const piId = await paymentIntentOf(org, invoiceId);
    const eventId = `evt_notice_${Date.now()}_replay`;

    expect((await postWebhook(piId, org.orgId, eventId)).status).toBe(200);
    expect((await postWebhook(piId, org.orgId, eventId)).status).toBe(200);
    // Même sans l'idempotence du webhook : un second passage de la transition ne recrée rien.
    await (app._nestApp.get(PayService) as InstanceType<PayServiceCtor>).markInvoicePaid(org.orgId, invoiceId);

    expect(await noticesOf(invoiceId)).toHaveLength(1);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
  });

  it("deux onPaid dans la même transaction : un seul insert, aucune transaction abîmée (ON CONFLICT DO NOTHING)", async () => {
    const org = await newOrg("NoticeTwice");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const notices = app._nestApp.get(NoticeService) as InstanceType<NoticeCtor>;

    await app.basePrisma.$transaction(async (tx) => {
      await tx.invoice.updateMany({
        where: { id: invoiceId, orgId: org.orgId },
        data: { status: "PAID", paidAt: new Date() },
      });
      await notices.onPaid(tx, org.orgId, invoiceId);
      await notices.onPaid(tx, org.orgId, invoiceId);
    });

    expect(await noticesOf(invoiceId)).toHaveLength(1);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
  });

  it("acompte 386 né payé : la transmission PENDING et la notice QUEUED naissent dans la même émission", async () => {
    const org = await newOrg("NoticeDeposit");
    await connect(org.orgId);

    const invoiceId = await depositInvoice(org, await createIssuableClient(app, org.orgId));

    const row = await transmissionOf(invoiceId);
    expect(row.status).toBe("PENDING");
    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ transmissionId: row.id, status: "QUEUED" });
    expect(notices[0].reportedData).toEqual([{ vatRatePercent: expect.any(String), amount: "120.00" }]);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
  });

  it("NOT_APPLICABLE (acheteur étranger) : aucune notice", async () => {
    const org = await newOrg("NoticeForeign");
    await connect(org.orgId);
    const clientId = await createIssuableClient(app, org.orgId, { country: "BE", siren: null });
    const invoiceId = await issuedInvoice(org, clientId);
    expect((await transmissionOf(invoiceId)).status).toBe("NOT_APPLICABLE");

    expect((await markPaid(org, invoiceId)).status).toBe(200);

    expect(await noticesOf(invoiceId)).toHaveLength(0);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(0);
  });

  it("GOODS : ligne NOT_DUE avec lastErrorCode GOODS, sans événement", async () => {
    const org = await newOrg("NoticeGoods");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId), true);

    expect((await markPaid(org, invoiceId)).status).toBe(200);

    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ status: "NOT_DUE", lastErrorCode: "GOODS", reportedData: [] });
    expect(notices[0].nextAttemptAt).toBeNull();
    const kinds = (await transmissionOf(invoiceId)).events.map((e) => e.kind);
    expect(kinds.some((kind) => kind.startsWith("COLLECTION_"))).toBe(false);
  });

  it("WR-02 : un total figé qui ne correspond plus à la ventilation TVA devient une notice FAILED visible, sans bloquer le paiement", async () => {
    const org = await newOrg("NoticeSplitMismatch");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await app.basePrisma.invoice.update({ where: { id: invoiceId }, data: { ttcTotal: "999.00" } });

    expect((await markPaid(org, invoiceId)).status).toBe(200);

    const notices = await noticesOf(invoiceId);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ status: "FAILED", lastErrorCode: "SPLIT_MISMATCH", reportedData: [] });
    expect(await eventKinds(invoiceId, "COLLECTION_FAILED")).toBe(1);
  });

  it("WR-03 : une exception pendant la lecture des instantanés ne fait pas échouer le paiement, la notice est FAILED non renvoyable", async () => {
    const org = await newOrg("NoticeUnreadable");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const notices = app._nestApp.get(NoticeService) as InstanceType<NoticeCtor>;
    const spy = vi
      .spyOn(notices as unknown as { buildRow: () => never }, "buildRow")
      .mockImplementation(() => {
        throw new TypeError("instantané illisible simulé");
      });

    try {
      expect((await markPaid(org, invoiceId)).status).toBe(200);
    } finally {
      spy.mockRestore();
    }

    expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("PAID");
    const rows = await noticesOf(invoiceId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "FAILED", lastErrorCode: "UNREADABLE_INVOICE", reportedData: [] });
    expect(await eventKinds(invoiceId, "COLLECTION_FAILED")).toBe(1);
  });

  it("aucune transmission (pas de connexion à l'émission) : aucune notice", async () => {
    const org = await newOrg("NoticeNoTransmission");
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    expect(await app.basePrisma.invoiceTransmission.count({ where: { invoiceId } })).toBe(0);

    expect((await markPaid(org, invoiceId)).status).toBe(200);

    expect(await noticesOf(invoiceId)).toHaveLength(0);
  });

  it("rollback : une transaction qui appelle onPaid puis échoue ne laisse ni notice ni événement", async () => {
    const org = await newOrg("NoticeRollback");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    const notices = app._nestApp.get(NoticeService) as InstanceType<NoticeCtor>;

    await expect(
      app.basePrisma.$transaction(async (tx) => {
        await tx.invoice.updateMany({
          where: { id: invoiceId, orgId: org.orgId },
          data: { status: "PAID", paidAt: new Date() },
        });
        await notices.onPaid(tx, org.orgId, invoiceId);
        expect(await tx.invoiceCollectionNotice.count({ where: { invoiceId } })).toBe(1);
        throw new Error("échec simulé après la notice");
      }),
    ).rejects.toThrow("échec simulé");

    expect(await noticesOf(invoiceId)).toHaveLength(0);
    expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(0);
    expect((await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
  });

  describe("rattrapage des notices manquantes", () => {
    // Facture PAYÉE dont le crochet n'a jamais tourné : passage à PAID directement par basePrisma.
    async function paidWithoutNotice(label: string): Promise<{ org: TestOrg; invoiceId: string }> {
      const org = await newOrg(label);
      await connect(org.orgId);
      const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
      await app.basePrisma.invoice.updateMany({
        where: { id: invoiceId, orgId: org.orgId },
        data: { status: "PAID", paidAt: new Date() },
      });
      expect(await noticesOf(invoiceId)).toHaveLength(0);
      return { org, invoiceId };
    }

    it("le passage du cron crée la notice manquante, un second passage ne crée rien", async () => {
      const { invoiceId } = await paidWithoutNotice("NoticeSweep");
      const job = app._nestApp.get(ReconcileJob) as InstanceType<ReconcileJobCtor>;

      await job.run();

      const notices = await noticesOf(invoiceId);
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({ status: "QUEUED", paidOn: parisToday(new Date()) });
      expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);

      await job.run();

      expect(await noticesOf(invoiceId)).toHaveLength(1);
      expect(await eventKinds(invoiceId, "COLLECTION_QUEUED")).toBe(1);
    });

    it("reconcile retourne 0 une fois la notice créée et ignore une transmission NOT_APPLICABLE", async () => {
      const { invoiceId } = await paidWithoutNotice("NoticeSweepCount");
      const org = await newOrg("NoticeSweepForeign");
      await connect(org.orgId);
      const foreign = await issuedInvoice(org, await createIssuableClient(app, org.orgId, { country: "BE", siren: null }));
      await app.basePrisma.invoice.updateMany({
        where: { id: foreign, orgId: org.orgId },
        data: { status: "PAID", paidAt: new Date() },
      });
      const notices = app._nestApp.get(NoticeService) as InstanceType<NoticeCtor>;

      expect(await notices.reconcile(new Date())).toBeGreaterThanOrEqual(1);
      expect(await notices.reconcile(new Date())).toBe(0);

      expect(await noticesOf(invoiceId)).toHaveLength(1);
      expect(await noticesOf(foreign)).toHaveLength(0);
    });
  });
});
