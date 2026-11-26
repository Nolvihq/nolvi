import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'envoi des notices d'encaissement (212) à la plateforme agréée (EINV-04, D-01, D-05) : Postgres réel, faux
// adaptateur du harnais, aucun appel réseau. Le cron est arrêté dans les apps de test : les specs appellent job.run()
// ou le service.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const AMOUNTS = [
  { vatRatePercent: "20", amount: "100.00" },
  { vatRatePercent: "5.5", amount: "10.55" },
];
const PAID_ON = "2026-11-20";
const LONG_AGO = new Date("2026-01-01T00:00:00.000Z");

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface Seeded {
  org: TestOrg;
  invoiceId: string;
  transmissionId: string;
  noticeId: string;
  paInvoiceId: string;
}

type JobModule = typeof import("./collection-dispatch.job");

describe("envoi des notices d'encaissement à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let jobModule: JobModule;
  let sharedOrg: TestOrg;
  let nextPaInvoiceId = 5000;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const job = () => app._nestApp.get(jobModule.CollectionDispatchJob) as InstanceType<JobModule["CollectionDispatchJob"]>;
  const noticeOf = (id: string) => app.basePrisma.invoiceCollectionNotice.findUniqueOrThrow({ where: { id } });
  const eventKindsOf = async (transmissionId: string) =>
    (
      await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId }, orderBy: { createdAt: "asc" } })
    )
      .map((event) => event.kind)
      .filter((kind) => kind.startsWith("COLLECTION_"));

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

  // Connexion ACTIVE avec identifiants chiffrés, par l'API (le faux répond OK avec le SIREN de l'org).
  async function connect(org: TestOrg): Promise<void> {
    const res = await fetch(`${app.baseUrl}${CONNECTION}`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ clientId: "client-collection", clientSecret: "secret-collection" }),
    });
    expect(res.status).toBe(200);
  }

  // Facture émise (transmission PENDING), puis transmission forcée au statut voulu et notice QUEUED due immédiatement.
  async function seeded(
    options: { org?: TestOrg; transmission?: "DEPOSITED" | "SUBMITTED"; nextAttemptAt?: Date } = {},
  ): Promise<Seeded> {
    const org = options.org ?? sharedOrg;
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);

    const paInvoiceId = String((nextPaInvoiceId += 1));
    const transmission = await app.basePrisma.invoiceTransmission.update({
      where: { invoiceId },
      data: { status: options.transmission ?? "DEPOSITED", paInvoiceId },
    });
    const notice = await app.basePrisma.invoiceCollectionNotice.create({
      data: {
        orgId: org.orgId,
        invoiceId,
        transmissionId: transmission.id,
        status: "QUEUED",
        reportedData: AMOUNTS,
        paidOn: PAID_ON,
        nextAttemptAt: options.nextAttemptAt ?? LONG_AGO,
      },
    });
    return { org, invoiceId, transmissionId: transmission.id, noticeId: notice.id, paInvoiceId };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    jobModule = await import("./collection-dispatch.job");
    sharedOrg = await newOrg("CollectionShared");
    await connect(sharedOrg);
  });

  afterAll(async () => {
    await app?.stop();
  });

  // Chaque cas part d'un état propre : les notices des cas précédents ne sont plus dues, le faux est remis à zéro.
  beforeEach(async () => {
    await app.basePrisma.invoiceCollectionNotice.updateMany({
      where: { status: { in: ["QUEUED", "SENDING"] } },
      data: { nextAttemptAt: null },
    });
    fake.calls.sendCollection.length = 0;
    fake.setCollectionResults([]);
  });

  it("tracer : une notice en file d'une facture déposée part chez la PA et devient SENT avec son événement", async () => {
    const { noticeId, transmissionId, paInvoiceId } = await seeded();

    await job().run();

    expect(fake.calls.sendCollection).toHaveLength(1);
    expect(fake.calls.sendCollection[0]).toEqual({ paInvoiceId, paidOn: PAID_ON, currency: "EUR", amounts: AMOUNTS });
    const row = await noticeOf(noticeId);
    expect(row.status).toBe("SENT");
    expect(row.paEventId).toMatch(/^fake-collection-/);
    expect(row.lockedUntil).toBeNull();
    expect(row.sendStartedAt).not.toBeNull();
    expect(await eventKindsOf(transmissionId)).toEqual(["COLLECTION_SENT"]);
  });
});
