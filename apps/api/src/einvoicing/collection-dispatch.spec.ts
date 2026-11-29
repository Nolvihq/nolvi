import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_LOST_RESPONSE, FakePaAdapter, fakeLifecycleEvents } from "@kessel/einvoicing";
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
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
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
type ServiceModule = typeof import("./collection-dispatch.service");

describe("envoi des notices d'encaissement à la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let jobModule: JobModule;
  let serviceModule: ServiceModule;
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
  const service = () =>
    app._nestApp.get(serviceModule.CollectionDispatchService) as InstanceType<ServiceModule["CollectionDispatchService"]>;
  // Instant simulé : le service prend l'heure en paramètre, aucune attente réelle.
  const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * MINUTE_MS);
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

  // Notice dont la transmission porte déjà un 212 stocké par le relevé.
  async function withStored212(): Promise<Seeded> {
    const result = await seeded();
    await app.basePrisma.invoiceTransmissionEvent.create({
      data: {
        orgId: result.org.orgId,
        transmissionId: result.transmissionId,
        kind: "PA_LIFECYCLE",
        paEventId: "777",
        lifecycleCode: "212",
        rawCode: "fr:212",
        occurredAt: new Date(),
      },
    });
    return result;
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    jobModule = await import("./collection-dispatch.job");
    serviceModule = await import("./collection-dispatch.service");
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

  afterEach(() => {
    vi.restoreAllMocks();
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

  describe("éligibilité de la réclamation", () => {
    it("une transmission SUBMITTED (pas DEPOSITED) n'est pas réclamée", async () => {
      const { noticeId } = await seeded({ transmission: "SUBMITTED" });

      expect(await service().dispatchDue(inMinutes(1))).toBe(0);

      expect(fake.calls.sendCollection).toHaveLength(0);
      expect((await noticeOf(noticeId)).status).toBe("QUEUED");
    });

    it("une connexion BLOCKED n'est pas réclamée, puis l'est une fois ACTIVE", async () => {
      const org = await newOrg("CollectionBlocked");
      await connect(org);
      const { noticeId } = await seeded({ org });
      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { status: "BLOCKED" } });

      expect(await service().dispatchDue(inMinutes(1))).toBe(0);
      expect(fake.calls.sendCollection).toHaveLength(0);

      await app.basePrisma.eInvoiceConnection.update({ where: { orgId: org.orgId }, data: { status: "ACTIVE" } });
      expect(await service().dispatchDue(inMinutes(1))).toBe(1);
      expect((await noticeOf(noticeId)).status).toBe("SENT");
    });

    it("une notice dont nextAttemptAt est dans le futur n'est pas réclamée", async () => {
      const { noticeId } = await seeded({ nextAttemptAt: inMinutes(30) });

      expect(await service().dispatchDue(inMinutes(1))).toBe(0);

      expect(fake.calls.sendCollection).toHaveLength(0);
      expect((await noticeOf(noticeId)).status).toBe("QUEUED");
    });

    it("deux dispatchDue concurrents ne réclament la notice qu'une fois", async () => {
      const { noticeId } = await seeded();
      const now = inMinutes(1);

      const counts = await Promise.all([service().dispatchDue(now), service().dispatchDue(now)]);

      expect(counts[0] + counts[1]).toBe(1);
      expect(fake.calls.sendCollection).toHaveLength(1);
      expect((await noticeOf(noticeId)).status).toBe("SENT");
    });
  });

  describe("issues de l'appel à la PA", () => {
    it("RETRYABLE : QUEUED, un essai, reprise dans une minute, événement COLLECTION_RETRYING", async () => {
      const { noticeId, transmissionId } = await seeded();
      fake.setCollectionResults([{ kind: "RETRYABLE", code: "HTTP_503" }]);
      const now = inMinutes(1);

      await service().dispatchDue(now);

      const row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "QUEUED", attempts: 1, lastErrorCode: "HTTP_503", lockedUntil: null });
      expect(row.nextAttemptAt?.getTime()).toBe(now.getTime() + MINUTE_MS);
      expect(await eventKindsOf(transmissionId)).toEqual(["COLLECTION_RETRYING"]);
    });

    it("huit passes RETRYABLE : FAILED RETRIES_EXHAUSTED avec COLLECTION_FAILED", async () => {
      const { noticeId, transmissionId } = await seeded();
      fake.setCollectionResults(Array.from({ length: 8 }, () => ({ kind: "RETRYABLE" as const, code: "HTTP_503" })));
      const base = Date.now();

      for (let pass = 1; pass <= 8; pass += 1) {
        await service().dispatchDue(new Date(base + pass * 2 * DAY_MS));
      }

      const row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "FAILED", lastErrorCode: "RETRIES_EXHAUSTED", attempts: 8, nextAttemptAt: null });
      expect(fake.calls.sendCollection).toHaveLength(8);
      const kinds = await eventKindsOf(transmissionId);
      expect(kinds.filter((kind) => kind === "COLLECTION_RETRYING")).toHaveLength(7);
      expect(kinds[kinds.length - 1]).toBe("COLLECTION_FAILED");
    });

    it("REFUSED : FAILED avec le code de la PA, jamais renvoyé", async () => {
      const { noticeId, transmissionId } = await seeded();
      fake.setCollectionResults([{ kind: "REFUSED", code: "HTTP_422" }]);

      await service().dispatchDue(inMinutes(1));
      await service().dispatchDue(inMinutes(60));

      const row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "FAILED", lastErrorCode: "HTTP_422", lockedUntil: null, nextAttemptAt: null });
      expect(fake.calls.sendCollection).toHaveLength(1);
      expect(await eventKindsOf(transmissionId)).toEqual(["COLLECTION_FAILED"]);
    });

    it("AUTH_FAILED : la connexion passe BLOCKED et la notice reste QUEUED, essai non compté", async () => {
      const org = await newOrg("CollectionAuth");
      await connect(org);
      const { noticeId } = await seeded({ org });
      fake.setCollectionResults([{ kind: "AUTH_FAILED" }]);

      await service().dispatchDue(inMinutes(1));

      const row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "QUEUED", attempts: 0, lockedUntil: null });
      const connection = await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: org.orgId } });
      expect(connection.status).toBe("BLOCKED");

      expect(await service().dispatchDue(inMinutes(5))).toBe(0);
      expect(fake.calls.sendCollection).toHaveLength(1);
    });
  });

  describe("jamais deux 212 pour une facture", () => {
    it("réponse perdue : le passage suivant adopte le 212 enregistré par la PA, un seul appel", async () => {
      const { noticeId, transmissionId, paInvoiceId } = await seeded();
      fake.setCollectionResults([FAKE_LOST_RESPONSE]);
      const first = new Date("2026-11-26T10:00:30.000Z");

      await service().dispatchDue(first);

      let row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "QUEUED", attempts: 1, lastErrorCode: "ADAPTER_ERROR" });
      expect(row.sendStartedAt?.getTime()).toBe(first.getTime());

      await service().dispatchDue(new Date(first.getTime() + 2 * MINUTE_MS));

      expect(fake.calls.sendCollection).toHaveLength(1);
      expect(fake.calls.sendCollection[0].paInvoiceId).toBe(paInvoiceId);
      row = await noticeOf(noticeId);
      const echo = fakeLifecycleEvents(paInvoiceId, ["212"], 1)[0];
      expect(row.status).toBe("SENT");
      expect(row.paEventId).toBe(echo.paEventId);
      expect(await eventKindsOf(transmissionId)).toEqual(["COLLECTION_RETRYING", "COLLECTION_SENT"]);
    });

    it("un 212 déjà stocké sur la transmission : notice SENT sans aucun appel à la PA", async () => {
      const { noticeId, org, transmissionId } = await withStored212();

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.sendCollection).toHaveLength(0);
      const row = await noticeOf(noticeId);
      expect(row).toMatchObject({ status: "SENT", paEventId: "777", lockedUntil: null });
      expect(row.orgId).toBe(org.orgId);
      expect(await eventKindsOf(transmissionId)).toEqual(["COLLECTION_SENT"]);
    });

    it("liste des événements RETRYABLE après un essai ambigu : aucun envoi à l'aveugle", async () => {
      const { noticeId } = await seeded();
      await app.basePrisma.invoiceCollectionNotice.update({ where: { id: noticeId }, data: { sendStartedAt: new Date() } });
      vi.spyOn(fake, "listInvoiceEvents").mockResolvedValueOnce({ kind: "RETRYABLE", code: "HTTP_503" });

      await service().dispatchDue(inMinutes(1));

      expect(fake.calls.sendCollection).toHaveLength(0);
      expect(await noticeOf(noticeId)).toMatchObject({ status: "QUEUED", attempts: 1, lastErrorCode: "HTTP_503" });
    });

    it("un 212 plus ancien que l'essai ambigu n'est pas adopté : la notice est envoyée", async () => {
      const { noticeId, paInvoiceId } = await seeded();
      const started = new Date("2026-11-26T10:00:00.000Z");
      await app.basePrisma.invoiceCollectionNotice.update({ where: { id: noticeId }, data: { sendStartedAt: started } });
      const old = { ...fakeLifecycleEvents(paInvoiceId, ["212"], 1)[0], occurredAt: "2026-11-26T09:00:00Z" };
      vi.spyOn(fake, "listInvoiceEvents").mockResolvedValueOnce({ kind: "OK", value: [old] });

      await service().dispatchDue(new Date(started.getTime() + MINUTE_MS));

      expect(fake.calls.sendCollection).toHaveLength(1);
      expect((await noticeOf(noticeId)).status).toBe("SENT");
    });
  });
});
