import pg from "pg";
import Stripe from "stripe";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import type { InvoiceDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'outbox de transmission (EINV-02, D-07, D-08) : Postgres réel, aucun mock, aucun appel réseau.
// Prouve que l'émission crée la ligne de transmission dans la même transaction que l'allocation du numéro.

// Identifiants dont le mapping DTO échoue (ligne illisible simulée) : vide par défaut, le vrai toInvoiceDto est délégué.
const poisoned = vi.hoisted(() => new Set<string>());
vi.mock("@kessel/invoicing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@kessel/invoicing")>();
  return {
    ...actual,
    toInvoiceDto: (row: Parameters<typeof actual.toInvoiceDto>[0]) => {
      if (poisoned.has(row.id)) throw new TypeError("ligne illisible simulée");
      return actual.toInvoiceDto(row);
    },
  };
});

const WEBHOOK_SECRET = "whsec_test_secret_kessel_outbox";
/** SIRET valide Luhn (SIREN 732829320) pour un client public. */
const PUBLIC_SIRET = "73282932000009";
const CREATE_ORG = "/api/auth/organization/create";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];

interface TestOrg {
  orgId: string;
  cookie: string;
}

// Import dynamique après le boot : ces modules tirent @kessel/auth, qui exige DATABASE_URL à l'import.
type OutboxCtor = typeof import("./transmission-outbox.service").TransmissionOutboxService;
type ReconcileJobCtor = typeof import("./transmission-reconcile.job").TransmissionReconcileJob;

describe("outbox de transmission : naissance à l'émission (real Postgres)", () => {
  let app: TestApp;
  // Faux de la PA injecté dans PA_PORT : sa capacité B2G décide du sort d'un acheteur public (D-14).
  const fake = new FakePaAdapter();
  let OutboxService: OutboxCtor;
  let ReconcileJob: ReconcileJobCtor;

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  // Org complète (identité vendeur émettable) avec un owner connecté.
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

  // Connexion PA posée par basePrisma (orgId explicite), activée à `activatedAt`.
  async function connect(
    orgId: string,
    status: "ACTIVE" | "BLOCKED" | "DISCONNECTED" = "ACTIVE",
    activatedAt: Date = new Date(Date.now() - 60_000),
  ): Promise<void> {
    await app.basePrisma.eInvoiceConnection.create({ data: { orgId, status, activatedAt } });
  }

  async function draft(org: TestOrg, clientOrgId?: string): Promise<string> {
    const res = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      ...(clientOrgId ? { clientOrgId } : {}),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function issue(org: TestOrg, invoiceId: string): Promise<void> {
    const res = await post(org.cookie, `/api/invoices/${invoiceId}/issue`);
    expect(res.status).toBe(201);
  }

  // Brouillon puis émission : renvoie l'id de la facture émise.
  async function issuedInvoice(org: TestOrg, clientOrgId?: string): Promise<string> {
    const id = await draft(org, clientOrgId);
    await issue(org, id);
    return id;
  }

  async function creditNote(org: TestOrg, invoiceId: string): Promise<string> {
    const res = await post(org.cookie, `/api/invoices/${invoiceId}/credit-note`);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  // Facture d'acompte née du webhook Stripe signé (parcours existant : createDeposit puis issueWithinTx).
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
        stripePaymentIntentId: `pi_outbox_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        kind: "DEPOSIT",
        status: "PENDING",
        amountCents: 12000,
        currency: "EUR",
      },
    });
    const payload = JSON.stringify({
      id: `evt_outbox_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      type: "payment_intent.succeeded",
      created: Math.floor(Date.now() / 1000),
      data: {
        object: { id: payment.stripePaymentIntentId, object: "payment_intent", status: "succeeded", metadata: { orgId } },
      },
    });
    const header = new Stripe(process.env.STRIPE_SECRET_KEY ?? "sk_test_not_for_prod").webhooks.generateTestHeaderString({
      payload,
      secret: WEBHOOK_SECRET,
    });
    const res = await fetch(`${app.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": header },
      body: payload,
    });
    expect(res.status).toBe(200);
    const deposit = await app.basePrisma.invoice.findFirstOrThrow({ where: { orgId, depositPaymentId: payment.id } });
    return deposit.id;
  }

  const transmissionsOf = (orgId: string) =>
    app.basePrisma.invoiceTransmission.findMany({ where: { orgId }, include: { events: true } });

  const transmissionOf = (invoiceId: string) =>
    app.basePrisma.invoiceTransmission.findUnique({ where: { invoiceId }, include: { events: true } });

  beforeAll(async () => {
    process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
    app = await bootTestApp({ disableThrottle: true, paPort: fake });
    ({ TransmissionOutboxService: OutboxService } = await import("./transmission-outbox.service"));
    ({ TransmissionReconcileJob: ReconcileJob } = await import("./transmission-reconcile.job"));
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("tracer : une facture émise avec une connexion active naît avec une transmission PENDING et un événement QUEUED", async () => {
    const org = await newOrg("OutboxTracer");
    await connect(org.orgId);
    const invoiceId = await draft(org, await createIssuableClient(app, org.orgId));

    await issue(org, invoiceId);

    const invoice = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: invoiceId, orgId: org.orgId } });
    expect(invoice.status).toBe("ISSUED");
    const rows = await transmissionsOf(org.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceId, status: "PENDING", reasonCode: null });
    expect(rows[0].nextAttemptAt).not.toBeNull();
    expect(rows[0].events.map((e) => e.kind)).toEqual(["QUEUED"]);
    expect(rows[0].events[0].orgId).toBe(org.orgId);
  });

  it("avoir 381 d'une facture émise : une transmission PENDING", async () => {
    const org = await newOrg("OutboxCredit");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));

    const creditId = await creditNote(org, invoiceId);

    const row = await transmissionOf(creditId);
    expect(row).toMatchObject({ status: "PENDING", reasonCode: null });
    expect(row?.events.map((e) => e.kind)).toEqual(["QUEUED"]);
  });

  it("facture d'acompte 386 puis avoir d'acompte 503 : une transmission PENDING chacun", async () => {
    const org = await newOrg("OutboxDeposit");
    await connect(org.orgId);
    const depositId = await depositInvoice(org, await createIssuableClient(app, org.orgId));

    expect(await transmissionOf(depositId)).toMatchObject({ status: "PENDING" });

    const depositCreditId = await creditNote(org, depositId);
    expect(await transmissionOf(depositCreditId)).toMatchObject({ status: "PENDING" });
  });

  it.each([
    ["client belge", { country: "BE", siren: null }, "FOREIGN_BUYER"],
    ["entité publique", { isPublicEntity: true, siren: PUBLIC_SIRET }, "PUBLIC_ENTITY"],
  ] as const)("%s : NOT_APPLICABLE avec la raison, sans événement", async (_label, overrides, reason) => {
    const org = await newOrg("OutboxScope");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId, { ...overrides }));

    const row = await transmissionOf(invoiceId);
    expect(row).toMatchObject({ status: "NOT_APPLICABLE", reasonCode: reason, nextAttemptAt: null });
    expect(row?.events).toEqual([]);
  });

  it("D-14 : acheteur public, la PA ne traite pas le B2G : l'émission réussit, NOT_APPLICABLE PUBLIC_ENTITY", async () => {
    fake.setCapabilities({ b2g: false });
    const org = await newOrg("OutboxB2gOff");
    await connect(org.orgId);
    const client = await createIssuableClient(app, org.orgId, { isPublicEntity: true, siren: PUBLIC_SIRET });

    const invoiceId = await issuedInvoice(org, client);

    const invoice = await app.basePrisma.invoice.findFirstOrThrow({ where: { id: invoiceId, orgId: org.orgId } });
    expect(invoice.status).toBe("ISSUED");
    const row = await transmissionOf(invoiceId);
    expect(row).toMatchObject({ status: "NOT_APPLICABLE", reasonCode: "PUBLIC_ENTITY", nextAttemptAt: null });
    expect(row?.events).toEqual([]);
  });

  it("D-14 : acheteur public, la PA traite le B2G : transmission PENDING avec un événement QUEUED", async () => {
    const org = await newOrg("OutboxB2gOn");
    await connect(org.orgId);
    const client = await createIssuableClient(app, org.orgId, { isPublicEntity: true, siren: PUBLIC_SIRET });
    fake.setCapabilities({ b2g: true });
    try {
      const invoiceId = await issuedInvoice(org, client);

      const row = await transmissionOf(invoiceId);
      expect(row).toMatchObject({ status: "PENDING", reasonCode: null });
      expect(row?.events.map((e) => e.kind)).toEqual(["QUEUED"]);
    } finally {
      fake.setCapabilities({ b2g: false });
    }
  });

  it("acheteur absent de l'instantané : NOT_APPLICABLE PRIVATE_BUYER, sans événement", async () => {
    // Une facture sans client ne s'émet pas par l'API (checklist légale) : le crochet est appelé directement.
    // Le client vivant est français à SIREN : seul l'instantané du DTO (null) peut donner PRIVATE_BUYER (D-08).
    const org = await newOrg("OutboxNoClient");
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await connect(org.orgId);
    const hook = app._nestApp.get(OutboxService);

    await app.basePrisma.$transaction((tx) =>
      hook.onIssued(tx, {
        id: invoiceId,
        orgId: org.orgId,
        docType: "INVOICE",
        correctedInvoiceId: null,
        buyerSnapshot: null,
      } as InvoiceDto),
    );

    const row = await transmissionOf(invoiceId);
    expect(row).toMatchObject({ status: "NOT_APPLICABLE", reasonCode: "PRIVATE_BUYER" });
    expect(row?.events).toEqual([]);
  });

  it("aucune connexion : aucune ligne ; connexion DISCONNECTED : aucune ligne", async () => {
    const none = await newOrg("OutboxNoConn");
    await issuedInvoice(none, await createIssuableClient(app, none.orgId));
    expect(await transmissionsOf(none.orgId)).toHaveLength(0);

    const disconnected = await newOrg("OutboxDisc");
    await connect(disconnected.orgId, "DISCONNECTED");
    await issuedInvoice(disconnected, await createIssuableClient(app, disconnected.orgId));
    expect(await transmissionsOf(disconnected.orgId)).toHaveLength(0);
  });

  it("connexion BLOCKED : les nouvelles factures restent en file (PENDING)", async () => {
    const org = await newOrg("OutboxBlocked");
    await connect(org.orgId, "BLOCKED");
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));

    expect(await transmissionOf(invoiceId)).toMatchObject({ status: "PENDING" });
  });

  it.each(["REJECTED", "REFUSED"] as const)(
    "avoir d'une facture dont la transmission est %s : NOT_APPLICABLE CORRECTS_REJECTED_OR_REFUSED",
    async (status) => {
      const org = await newOrg("OutboxRej");
      await connect(org.orgId);
      const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
      await app.basePrisma.invoiceTransmission.update({ where: { invoiceId }, data: { status } });

      const creditId = await creditNote(org, invoiceId);

      const row = await transmissionOf(creditId);
      expect(row).toMatchObject({ status: "NOT_APPLICABLE", reasonCode: "CORRECTS_REJECTED_OR_REFUSED" });
      expect(row?.events).toEqual([]);
    },
  );

  it.each(["RETRIES_EXHAUSTED", "PRECHECK", "FILE_NOT_READY"] as const)(
    "avoir d'une facture FAILED %s jamais acceptée par la PA : NOT_APPLICABLE CORRECTS_UNACCEPTED",
    async (reasonCode) => {
      const org = await newOrg("OutboxFailed");
      await connect(org.orgId);
      const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
      await app.basePrisma.invoiceTransmission.update({
        where: { invoiceId },
        data: { status: "FAILED", reasonCode, paInvoiceId: null },
      });

      const creditId = await creditNote(org, invoiceId);

      const row = await transmissionOf(creditId);
      expect(row).toMatchObject({ status: "NOT_APPLICABLE", reasonCode: "CORRECTS_UNACCEPTED", nextAttemptAt: null });
      expect(row?.events).toEqual([]);
    },
  );

  it("avoir d'une facture FAILED CONNECTION_REPLACED ou FAILED avec un identifiant PA : transmis (l'envoi a pu aboutir)", async () => {
    const org = await newOrg("OutboxFailedKept");
    await connect(org.orgId);
    const replaced = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await app.basePrisma.invoiceTransmission.update({
      where: { invoiceId: replaced },
      data: { status: "FAILED", reasonCode: "CONNECTION_REPLACED", paInvoiceId: null },
    });
    const accepted = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await app.basePrisma.invoiceTransmission.update({
      where: { invoiceId: accepted },
      data: { status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", paInvoiceId: "pa-9" },
    });

    expect(await transmissionOf(await creditNote(org, replaced))).toMatchObject({ status: "PENDING" });
    expect(await transmissionOf(await creditNote(org, accepted))).toMatchObject({ status: "PENDING" });
  });

  it("avoir d'une facture dont la transmission est DEPOSITED : transmis normalement", async () => {
    const org = await newOrg("OutboxDep");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await app.basePrisma.invoiceTransmission.update({ where: { invoiceId }, data: { status: "DEPOSITED" } });

    const creditId = await creditNote(org, invoiceId);

    expect(await transmissionOf(creditId)).toMatchObject({ status: "PENDING" });
  });

describe("rattrapage des transmissions manquantes", () => {
    const outbox = () => app._nestApp.get(OutboxService) as InstanceType<OutboxCtor>;

    // Facture émise AVANT la connexion (le crochet n'a donc rien écrit), puis connexion activée à `activatedAt`.
    async function orphanInvoice(label: string, activatedAt: Date): Promise<{ org: TestOrg; invoiceId: string }> {
      const org = await newOrg(label);
      const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
      await connect(org.orgId, "ACTIVE", activatedAt);
      expect(await transmissionOf(invoiceId)).toBeNull();
      return { org, invoiceId };
    }

    it("crée la ligne manquante d'une facture émise après l'activation, une seule fois", async () => {
      const { invoiceId } = await orphanInvoice("ReconcileOne", new Date(Date.now() - 60_000));

      expect(await outbox().reconcile(new Date())).toBe(1);

      const row = await transmissionOf(invoiceId);
      expect(row).toMatchObject({ status: "PENDING" });
      expect(row?.events.map((e) => e.kind)).toEqual(["QUEUED"]);
      expect(await outbox().reconcile(new Date())).toBe(0);
    });

    it("ne rattrape ni une facture émise avant l'activation, ni un brouillon, ni une facture déjà transmise", async () => {
      const { org, invoiceId } = await orphanInvoice("ReconcileSkip", new Date(Date.now() + 3_600_000));
      const draftId = await draft(org, await createIssuableClient(app, org.orgId));
      const queued = await newOrg("ReconcileQueued");
      await connect(queued.orgId);
      const queuedId = await issuedInvoice(queued, await createIssuableClient(app, queued.orgId));

      expect(await outbox().reconcile(new Date())).toBe(0);

      expect(await transmissionOf(invoiceId)).toBeNull();
      expect(await transmissionOf(draftId)).toBeNull();
      expect(await transmissionsOf(queued.orgId)).toHaveLength(1);
      expect((await transmissionOf(queuedId))?.events).toHaveLength(1);
    });

    it("deux rattrapages concurrents ne créent qu'une ligne (unique invoiceId, P2002 absorbé)", async () => {
      const { org, invoiceId } = await orphanInvoice("ReconcileRace", new Date(Date.now() - 60_000));

      const counts = await Promise.all([outbox().reconcile(new Date()), outbox().reconcile(new Date())]);

      expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
      expect(await transmissionsOf(org.orgId)).toHaveLength(1);
      expect((await transmissionOf(invoiceId))?.events).toHaveLength(1);
    });

    it("une ligne illisible est sautée et journalisée : les autres factures et les autres orgs sont rattrapées", async () => {
      const bad = await orphanInvoice("ReconcileBad", new Date(Date.now() - 60_000));
      const good = await orphanInvoice("ReconcileGood", new Date(Date.now() - 60_000));
      poisoned.add(bad.invoiceId);
      const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      let count: number;
      try {
        count = await outbox().reconcile(new Date());
      } finally {
        poisoned.clear();
      }

      expect(count).toBe(1);
      expect(await transmissionOf(bad.invoiceId)).toBeNull();
      expect(await transmissionOf(good.invoiceId)).toMatchObject({ status: "PENDING" });
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("Rattrapage de transmission en échec"));
      logged.mockRestore();
      expect(await outbox().reconcile(new Date())).toBe(1);
      expect(await transmissionOf(bad.invoiceId)).toMatchObject({ status: "PENDING" });
    });

    // Trois factures émises d'une même org avant la connexion, de la plus ancienne à la plus récente.
    async function threeOrphansOfOneOrg(label: string): Promise<{ org: TestOrg; ids: string[] }> {
      const org = await newOrg(label);
      const clientOrgId = await createIssuableClient(app, org.orgId);
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) ids.push(await issuedInvoice(org, clientOrgId));
      await connect(org.orgId, "ACTIVE", new Date(Date.now() - 3_600_000));
      return { org, ids };
    }

    it("des lignes qui échouent toujours en tête de page ne privent plus de rattrapage celles qui suivent (06 POSTFIX M6)", async () => {
      const { ids } = await threeOrphansOfOneOrg("ReconcilePaged");
      const limits = outbox().reconcileLimits;
      const saved = { ...limits };
      limits.pageSize = 2;
      poisoned.add(ids[0]);
      poisoned.add(ids[1]);
      const logged = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      let count: number;
      try {
        count = await outbox().reconcile(new Date());
      } finally {
        poisoned.clear();
        Object.assign(limits, saved);
      }

      expect(count).toBe(1);
      expect(await transmissionOf(ids[0])).toBeNull();
      expect(await transmissionOf(ids[1])).toBeNull();
      expect(await transmissionOf(ids[2])).toMatchObject({ status: "PENDING" });
      expect(logged).toHaveBeenCalledTimes(2);
      logged.mockRestore();
      // Les lignes redevenues lisibles sont rattrapées au passage suivant (et ne faussent pas les cas suivants).
      expect(await outbox().reconcile(new Date())).toBe(2);
    });

    it("un passage ne lit jamais plus de maxPages pages par org, le suivant reprend le reste", async () => {
      const { ids } = await threeOrphansOfOneOrg("ReconcileBounded");
      const limits = outbox().reconcileLimits;
      const saved = { ...limits };
      limits.pageSize = 1;
      limits.maxPages = 2;

      let first: number;
      try {
        first = await outbox().reconcile(new Date());
      } finally {
        Object.assign(limits, saved);
      }

      expect(first).toBe(2);
      expect(await transmissionOf(ids[0])).not.toBeNull();
      expect(await transmissionOf(ids[1])).not.toBeNull();
      expect(await transmissionOf(ids[2])).toBeNull();
      expect(await outbox().reconcile(new Date())).toBe(1);
      expect(await transmissionOf(ids[2])).toMatchObject({ status: "PENDING" });
    });

    it("le cron est planifié toutes les 10 minutes en Europe/Paris et cède au verrou einvoice-reconcile tenu ailleurs", async () => {
      const { SchedulerRegistry } = await import("@nestjs/schedule");
      const cron = (app._nestApp.get(SchedulerRegistry) as InstanceType<typeof SchedulerRegistry>).getCronJob(
        "einvoice-reconcile",
      );
      expect(cron.cronTime.source).toBe("*/10 * * * *");
      expect(cron.cronTime.timeZone).toBe("Europe/Paris");

      const { invoiceId } = await orphanInvoice("ReconcileLock", new Date(Date.now() - 60_000));
      const job = app._nestApp.get(ReconcileJob) as InstanceType<ReconcileJobCtor>;
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("SELECT pg_advisory_lock(hashtext($1))", ["einvoice-reconcile"]);
        await job.run();
        expect(await transmissionOf(invoiceId)).toBeNull();
        await holder.query("SELECT pg_advisory_unlock(hashtext($1))", ["einvoice-reconcile"]);
      } finally {
        await holder.end();
      }

      await job.run();

      expect(await transmissionOf(invoiceId)).toMatchObject({ status: "PENDING" });
    });
  });
});
