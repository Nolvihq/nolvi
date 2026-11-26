import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// e2e de l'envoi à la plateforme agréée (EINV-02, EINV-05, D-09, D-10) : Postgres réel, faux adaptateur du harnais,
// aucun appel réseau. Le cron est arrêté dans les apps de test : les specs appellent job.run() ou le service.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const FACTURX_BYTES = Buffer.from("%PDF-1.7 factur-x de test, premiere version");

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface Queued {
  org: TestOrg;
  invoiceId: string;
  transmissionId: string;
}

type DispatchModule = typeof import("./transmission-dispatch.service");
type JobModule = typeof import("./transmission-dispatch.job");
type StorageModule = typeof import("@kessel/proposals");

describe("envoi des transmissions à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let dispatchModule: DispatchModule;
  let jobModule: JobModule;
  let storageModule: StorageModule;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const service = () =>
    app._nestApp.get(dispatchModule.TransmissionDispatchService) as InstanceType<DispatchModule["TransmissionDispatchService"]>;
  const job = () => app._nestApp.get(jobModule.TransmissionDispatchJob) as InstanceType<JobModule["TransmissionDispatchJob"]>;
  const storage = () =>
    app._nestApp.get(storageModule.StorageService) as unknown as {
      putFacturxPdf(orgId: string, invoiceId: string, pdf: Buffer): Promise<string>;
      getTransmittedPdf(key: string): Promise<Buffer>;
    };

  const rowOf = (id: string) => app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id } });
  const eventKindsOf = async (id: string) =>
    (await app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId: id }, orderBy: { createdAt: "asc" } })).map(
      (event) => event.kind,
    );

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
      body: JSON.stringify({ clientId: "client-dispatch", clientSecret: "secret-dispatch" }),
    });
    expect(res.status).toBe(200);
  }

  // Facture émise sur une org connectée : une transmission PENDING. facturxStatus reste ce que l'émission a produit
  // (le service Factur-X est absent en test) ; `facturx` le force ensuite.
  async function queued(options: { facturx?: "DONE" | "PENDING" | "FAILED"; org?: TestOrg } = {}): Promise<Queued> {
    const org = options.org ?? (await newOrg("Dispatch"));
    if (!options.org) await connect(org);
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });

    const facturx = options.facturx ?? "DONE";
    await app.basePrisma.invoice.update({
      where: { id: invoiceId },
      data: { facturxStatus: facturx, facturxError: facturx === "FAILED" ? "Service Factur-X indisponible" : null },
    });
    if (facturx === "DONE") await storage().putFacturxPdf(org.orgId, invoiceId, FACTURX_BYTES);
    return { org, invoiceId, transmissionId: transmission.id };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    dispatchModule = await import("./transmission-dispatch.service");
    jobModule = await import("./transmission-dispatch.job");
    storageModule = await import("@kessel/proposals");
  });

  afterAll(async () => {
    await app?.stop();
  });

  // Chaque cas part d'un état propre : les lignes des cas précédents ne sont plus dues, le faux est remis à zéro.
  beforeEach(async () => {
    await app.basePrisma.invoiceTransmission.updateMany({
      where: { status: { in: ["PENDING", "SUBMITTING"] } },
      data: { nextAttemptAt: null },
    });
    fake.calls.submit.length = 0;
    fake.calls.findSubmitted.length = 0;
    fake.setSubmitResults([]);
  });

  it("tracer : un document en file part chez la PA avec ses octets figés et devient SUBMITTED", async () => {
    const { transmissionId, org, invoiceId } = await queued();

    await job().run();

    expect(fake.calls.submit).toHaveLength(1);
    expect(Buffer.from(fake.calls.submit[0].bytes).equals(FACTURX_BYTES)).toBe(true);
    expect(fake.calls.submit[0].externalId).toBe(transmissionId);

    const row = await rowOf(transmissionId);
    expect(row.status).toBe("SUBMITTED");
    expect(row.paInvoiceId).toMatch(/^fake-/);
    expect(row.frozenSha256).toBe(sha256(FACTURX_BYTES));
    expect(row.frozenKey).toBe(`invoices/${org.orgId}/${invoiceId}/transmitted-${transmissionId}.pdf`);
    expect(row.attempts).toBe(1);
    expect(row.lockedUntil).toBeNull();
    expect(row.submitStartedAt).not.toBeNull();
    expect(await eventKindsOf(transmissionId)).toEqual(["QUEUED", "FILE_FROZEN", "SENT"]);
    expect((await storage().getTransmittedPdf(row.frozenKey ?? "")).equals(FACTURX_BYTES)).toBe(true);
  });
});
