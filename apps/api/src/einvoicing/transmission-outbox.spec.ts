import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { InvoiceDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";
import { TransmissionOutboxService } from "./transmission-outbox.service";

// e2e de l'outbox de transmission (EINV-02, D-07, D-08) : Postgres réel, aucun mock, aucun appel réseau.
// Prouve que l'émission crée la ligne de transmission dans la même transaction que l'allocation du numéro.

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

describe("outbox de transmission : naissance à l'émission (real Postgres)", () => {
  let app: TestApp;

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
    app = await bootTestApp({ disableThrottle: true });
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

  it("acheteur absent de l'instantané : NOT_APPLICABLE PRIVATE_BUYER, sans événement", async () => {
    // Une facture sans client ne s'émet pas par l'API (checklist légale) : le crochet est appelé directement.
    // Le client vivant est français à SIREN : seul l'instantané du DTO (null) peut donner PRIVATE_BUYER (D-08).
    const org = await newOrg("OutboxNoClient");
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await connect(org.orgId);
    const hook = app._nestApp.get(TransmissionOutboxService);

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

  it("avoir d'une facture dont la transmission est DEPOSITED : transmis normalement", async () => {
    const org = await newOrg("OutboxDep");
    await connect(org.orgId);
    const invoiceId = await issuedInvoice(org, await createIssuableClient(app, org.orgId));
    await app.basePrisma.invoiceTransmission.update({ where: { invoiceId }, data: { status: "DEPOSITED" } });

    const creditId = await creditNote(org, invoiceId);

    expect(await transmissionOf(creditId)).toMatchObject({ status: "PENDING" });
  });
});
