import { createHash } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_LOST_RESPONSE, FakePaAdapter, fakeLifecycleEvents } from "@kessel/einvoicing";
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
const REGENERATED_BYTES = Buffer.from("%PDF-1.7 factur-x regenere par l'envoi");
const MINUTE_MS = 60_000;
/** SIRET valide Luhn (SIREN 732829320) pour un client public. */
const PUBLIC_SIRET = "73282932000009";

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
type FinalizationModule = typeof import("../invoices/invoice-finalization.service");

describe("envoi des transmissions à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let dispatchModule: DispatchModule;
  let jobModule: JobModule;
  let storageModule: StorageModule;
  let finalizationModule: FinalizationModule;
  let sharedOrg: TestOrg;
  let nextPaEventId = 1000;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const service = () =>
    app._nestApp.get(dispatchModule.TransmissionDispatchService) as InstanceType<DispatchModule["TransmissionDispatchService"]>;
  const finalization = () =>
    app._nestApp.get(finalizationModule.InvoiceFinalizationService) as InstanceType<
      FinalizationModule["InvoiceFinalizationService"]
    >;
  // Instant simulé : le service prend l'heure en paramètre, aucune attente réelle.
  const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * MINUTE_MS);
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
  async function queued(
    options: { facturx?: "DONE" | "PENDING" | "FAILED"; org?: TestOrg; publicBuyer?: boolean } = {},
  ): Promise<Queued> {
    const org = options.org ?? sharedOrg;
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(
        app,
        org.orgId,
        options.publicBuyer ? { isPublicEntity: true, siren: PUBLIC_SIRET } : {},
      ),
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
    finalizationModule = await import("../invoices/invoice-finalization.service");
    sharedOrg = await newOrg("DispatchShared");
    await connect(sharedOrg);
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
    fake.setCapabilities({ b2g: false });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  describe("régime de traitement (D-14)", () => {
    it("une facture d'un acheteur privé part avec processingRule B2B", async () => {
      await queued();

      await job().run();

      expect(fake.calls.submit).toHaveLength(1);
      expect(fake.calls.submit[0].processingRule).toBe("B2B");
    });

    it("la PA déclare le B2G : la facture d'un acheteur public part avec processingRule B2G", async () => {
      fake.setCapabilities({ b2g: true });
      const { transmissionId } = await queued({ publicBuyer: true });

      await job().run();

      expect(fake.calls.submit).toHaveLength(1);
      expect(fake.calls.submit[0].processingRule).toBe("B2G");
      expect((await rowOf(transmissionId)).status).toBe("SUBMITTED");
    });

    it("le régime suit l'instantané figé : un client devenu public après l'émission part toujours en B2B", async () => {
      const { invoiceId } = await queued();
      const invoice = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
      await app.basePrisma.clientOrg.updateMany({
        where: { id: invoice.clientOrgId ?? "" },
        data: { isPublicEntity: true },
      });

      await job().run();

      expect(fake.calls.submit[0].processingRule).toBe("B2B");
    });
  });

  describe("porte Factur-X", () => {
    it("Factur-X PENDING depuis 2 minutes : aucun envoi, reprise dans une minute, essais inchangés", async () => {
      const { transmissionId } = await queued({ facturx: "PENDING" });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { createdAt: new Date(Date.now() - 2 * MINUTE_MS) },
      });
      const regenerate = vi.spyOn(finalization(), "regenerateFacturx");
      const now = new Date();

      await service().dispatchDue(now);

      expect(fake.calls.submit).toHaveLength(0);
      expect(regenerate).not.toHaveBeenCalled();
      const row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "PENDING", attempts: 0, fileAttempts: 0, lockedUntil: null });
      expect(row.nextAttemptAt?.getTime()).toBe(now.getTime() + MINUTE_MS);
    });

    it("Factur-X FAILED : trois régénérations puis FAILED FILE_NOT_READY, jamais de submit", async () => {
      const { transmissionId } = await queued({ facturx: "FAILED" });
      const regenerate = vi
        .spyOn(finalization(), "regenerateFacturx")
        .mockImplementation(async (_orgId, invoice) => ({ ...invoice, facturxStatus: "FAILED" }));
      const first = inMinutes(0);

      await service().dispatchDue(first);
      let row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "PENDING", fileAttempts: 1, attempts: 0, lockedUntil: null });
      expect(row.nextAttemptAt?.getTime()).toBe(first.getTime() + MINUTE_MS);

      await service().dispatchDue(inMinutes(2));
      row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "PENDING", fileAttempts: 2 });

      await service().dispatchDue(inMinutes(10));
      row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "FAILED", reasonCode: "FILE_NOT_READY", fileAttempts: 3, lockedUntil: null, nextAttemptAt: null });
      expect(regenerate).toHaveBeenCalledTimes(3);
      expect(fake.calls.submit).toHaveLength(0);
      const failed = await app.basePrisma.invoiceTransmissionEvent.findFirstOrThrow({
        where: { transmissionId, kind: "FAILED" },
      });
      expect(failed.reason).toBe("FILE_NOT_READY");
    });

    it("Factur-X PENDING depuis plus de 10 minutes : régénéré, puis gel et envoi dans le même passage", async () => {
      const { transmissionId } = await queued({ facturx: "PENDING" });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { createdAt: new Date(Date.now() - 11 * MINUTE_MS) },
      });
      const regenerate = vi.spyOn(finalization(), "regenerateFacturx").mockImplementation(async (orgId, invoice) => {
        await storage().putFacturxPdf(orgId, invoice.id, REGENERATED_BYTES);
        await app.basePrisma.invoice.update({ where: { id: invoice.id }, data: { facturxStatus: "DONE" } });
        return { ...invoice, facturxStatus: "DONE" };
      });

      await service().dispatchDue(new Date());

      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(fake.calls.submit).toHaveLength(1);
      expect(Buffer.from(fake.calls.submit[0].bytes).equals(REGENERATED_BYTES)).toBe(true);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "SUBMITTED", fileAttempts: 0, attempts: 1 });
    });
  });

  describe("issues de l'envoi", () => {
    it("erreur réessayable : reste SUBMITTING au palier, l'essai suivant cherche par external_id avant de renvoyer", async () => {
      const { transmissionId } = await queued();
      fake.setSubmitResults([{ kind: "RETRYABLE", code: "HTTP_503" }]);
      const first = new Date();

      await service().dispatchDue(first);

      let row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "SUBMITTING", attempts: 1, paInvoiceId: null, lockedUntil: null });
      expect(row.nextAttemptAt?.getTime()).toBe(first.getTime() + MINUTE_MS);
      expect(fake.calls.findSubmitted).toHaveLength(0);

      await service().dispatchDue(inMinutes(2));

      expect(fake.calls.findSubmitted).toEqual([transmissionId]);
      expect(fake.calls.submit).toHaveLength(2);
      row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "SUBMITTED", attempts: 2 });
      expect(row.paInvoiceId).not.toBeNull();
    });

    it("au 8e essai réessayable : FAILED RETRIES_EXHAUSTED et événement FAILED", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "SUBMITTING", attempts: 7, submitStartedAt: new Date(Date.now() - 60 * MINUTE_MS), nextAttemptAt: new Date() },
      });
      fake.setSubmitResults([{ kind: "RETRYABLE", code: "HTTP_503" }]);

      await service().dispatchDue(inMinutes(1));

      const row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "FAILED", reasonCode: "RETRIES_EXHAUSTED", attempts: 8, lockedUntil: null, nextAttemptAt: null });
      expect(await eventKindsOf(transmissionId)).toContain("FAILED");
    });

    it("réponse perdue : le passage suivant retrouve la facture par external_id, sans second submit", async () => {
      const { transmissionId } = await queued();
      fake.setSubmitResults([FAKE_LOST_RESPONSE]);

      await service().dispatchDue(new Date());

      expect(await rowOf(transmissionId)).toMatchObject({ status: "SUBMITTING", attempts: 1, paInvoiceId: null });
      const accepted = (fake as unknown as { acceptedExternalIds: Record<string, string> }).acceptedExternalIds[transmissionId];
      expect(accepted).toBeDefined();
      fake.push(...fakeLifecycleEvents(accepted, ["200", "201"], nextPaEventId));
      nextPaEventId += 10;

      await service().dispatchDue(inMinutes(2));

      expect(fake.calls.submit).toHaveLength(1);
      expect(fake.calls.findSubmitted).toEqual([transmissionId]);
      const row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "DEPOSITED", paInvoiceId: accepted, lifecycleCode: "201", lockedUntil: null });
      const kinds = await eventKindsOf(transmissionId);
      expect(kinds).toContain("SENT");
      expect(kinds.filter((kind) => kind === "PA_LIFECYCLE")).toHaveLength(2);
    });

    it("refus synchrone : FAILED PRECHECK, pas d'identifiant PA, jamais Rejetée", async () => {
      const { transmissionId } = await queued();
      fake.setSubmitResults([{ kind: "REFUSED", code: "http_400" }]);

      await service().dispatchDue(new Date());

      const row = await rowOf(transmissionId);
      expect(row).toMatchObject({ status: "FAILED", reasonCode: "PRECHECK", paInvoiceId: null, lockedUntil: null, nextAttemptAt: null });
      expect(row.status).not.toBe("REJECTED");
      const failed = await app.basePrisma.invoiceTransmissionEvent.findFirstOrThrow({ where: { transmissionId, kind: "FAILED" } });
      expect(failed.reason).toBe("PRECHECK");
    });

    it("identifiants refusés : connexion BLOCKED, transmission remise PENDING sans essai compté, plus réclamée", async () => {
      const org = await newOrg("DispatchAuth");
      await connect(org);
      const { transmissionId } = await queued({ org });
      fake.setSubmitResults([{ kind: "AUTH_FAILED" }]);

      await service().dispatchDue(new Date());

      const connection = await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: org.orgId } });
      expect(connection.status).toBe("BLOCKED");
      expect(await rowOf(transmissionId)).toMatchObject({ status: "PENDING", attempts: 0, lockedUntil: null });
      expect(fake.calls.submit).toHaveLength(1);

      await service().dispatchDue(inMinutes(5));

      expect(fake.calls.submit).toHaveLength(1);
    });
  });

  describe("réclamation", () => {
    it("deux exécutions concurrentes ne soumettent le document qu'une fois", async () => {
      const { transmissionId } = await queued();
      const now = new Date();

      await Promise.all([service().dispatchDue(now), service().dispatchDue(now), service().dispatchDue(now)]);

      expect(fake.calls.submit).toHaveLength(1);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "SUBMITTED", attempts: 1 });
    });

    it("un statut terminal n'est jamais réclamé", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { status: "REJECTED", nextAttemptAt: new Date(Date.now() - MINUTE_MS) },
      });

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.submit).toHaveLength(0);
      expect(await rowOf(transmissionId)).toMatchObject({ status: "REJECTED", attempts: 0, lockedUntil: null });
    });

    it("un bail non expiré protège la ligne ; expiré, elle est reprise", async () => {
      const { transmissionId } = await queued();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: transmissionId },
        data: { lockedUntil: inMinutes(4) },
      });

      await service().dispatchDue(new Date());
      expect(fake.calls.submit).toHaveLength(0);

      await service().dispatchDue(inMinutes(6));
      expect(fake.calls.submit).toHaveLength(1);
    });
  });
});
