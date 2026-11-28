import { Logger } from "@nestjs/common";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakePaAdapter, fakeLifecycleEvents, type PaEvent } from "@kessel/einvoicing";
import { bootTestApp } from "../test-app";
import { ISSUABLE_SIREN, createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";
import { TransmissionEventsWriter } from "./transmission-events.writer";

// e2e du relevé des événements de la plateforme agréée (EINV-03, D-06, D-09) : Postgres réel, faux adaptateur du
// harnais, aucun appel réseau. Le cron est arrêté dans les apps de test : les specs appellent job.run() ou le service.

const KEYRING = `k1:${"ab".repeat(32)}`;
const CREATE_ORG = "/api/auth/organization/create";
const CONNECTION = "/api/einvoicing/connection";
const FREE_LINES = [
  { sourceType: "FREE", description: "Conseil", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
];
const MINUTE_MS = 60_000;

interface TestOrg {
  orgId: string;
  cookie: string;
}

interface Submitted {
  org: TestOrg;
  invoiceId: string;
  transmissionId: string;
  paInvoiceId: string;
}

interface DetailBody {
  transmission: {
    id: string;
    status: string;
    lifecycleCode: string | null;
    reasonCode: string | null;
    paReason: string | null;
    canRetry: boolean;
    connectionBlocked: boolean;
    frozenSha256: string | null;
    collection: { state: string; nextAttemptAt: string | null; canResend: boolean } | null;
    events: { id: string; kind: string; lifecycleCode: string | null; reason: string | null; occurredAt: string }[];
  } | null;
}

type JobModule = typeof import("./transmission-poll.job");
type DispatchJobModule = typeof import("./transmission-dispatch.job");
type PollModule = typeof import("./transmission-poll.service");

describe("relevé des événements de la plateforme agréée (real Postgres, faux adaptateur)", () => {
  let app: TestApp;
  let jobModule: JobModule;
  let pollModule: PollModule;
  let dispatchJobModule: DispatchJobModule;
  let sharedOrg: TestOrg;
  let otherOrg: TestOrg;
  let nextPaEventId = 1000;
  let nextPaInvoice = 1;
  const fake = new FakePaAdapter({ connection: { ok: true, env: "sandbox", companySiren: ISSUABLE_SIREN } });

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const get = (cookie: string, path: string): Promise<Response> => fetch(`${app.baseUrl}${path}`, { headers: { cookie } });

  const job = () => app._nestApp.get(jobModule.TransmissionPollJob) as InstanceType<JobModule["TransmissionPollJob"]>;
  const dispatchJob = () =>
    app._nestApp.get(dispatchJobModule.TransmissionDispatchJob) as InstanceType<DispatchJobModule["TransmissionDispatchJob"]>;
  const service = () =>
    app._nestApp.get(pollModule.TransmissionPollService) as InstanceType<PollModule["TransmissionPollService"]>;

  async function detailOf(org: TestOrg, invoiceId: string): Promise<DetailBody["transmission"]> {
    const res = await get(org.cookie, `/api/einvoicing/invoices/${invoiceId}/transmission`);
    expect(res.status).toBe(200);
    return ((await res.json()) as DetailBody).transmission;
  }

  const rowOf = (id: string) => app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { id } });
  const cursorOf = async (orgId: string) =>
    (await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId } })).lastEventId;

  // Événements du faux : identifiants croissants, dates proches de maintenant (l'historique est trié par date).
  function lifecycle(paInvoiceId: string, codes: Parameters<typeof fakeLifecycleEvents>[1]): PaEvent[] {
    const events = fakeLifecycleEvents(paInvoiceId, codes, nextPaEventId).map((event, index) => ({
      ...event,
      occurredAt: new Date(Date.now() + (index + 1) * 1000).toISOString(),
    }));
    nextPaEventId += codes.length;
    return events;
  }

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

  async function connect(org: TestOrg): Promise<void> {
    const res = await fetch(`${app.baseUrl}${CONNECTION}`, {
      method: "PUT",
      headers: { "content-type": "application/json", cookie: org.cookie },
      body: JSON.stringify({ clientId: "client-poll", clientSecret: "secret-poll" }),
    });
    expect(res.status).toBe(200);
  }

  // Facture émise puis transmission posée SUBMITTED avec un identifiant PA, comme après un envoi réussi (06-05).
  async function submitted(
    options: { org?: TestOrg; submitStartedAt?: Date; status?: "SUBMITTED" | "DEPOSITED" | "FAILED" } = {},
  ): Promise<Submitted> {
    const org = options.org ?? sharedOrg;
    const draft = await post(org.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      freeLines: FREE_LINES,
      clientOrgId: await createIssuableClient(app, org.orgId),
    });
    expect(draft.status).toBe(201);
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await post(org.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    const transmission = await app.basePrisma.invoiceTransmission.findUniqueOrThrow({ where: { invoiceId } });

    const submitStartedAt = options.submitStartedAt ?? new Date();
    const paInvoiceId = `pa-poll-${nextPaInvoice++}`;
    await app.basePrisma.invoiceTransmission.update({
      where: { id: transmission.id },
      data: {
        status: options.status ?? "SUBMITTED",
        paInvoiceId,
        submitStartedAt,
        // L'envoi réussi écrit lastEventAt : le rattrapage mesure l'ancienneté depuis cet instant.
        lastEventAt: submitStartedAt,
        nextAttemptAt: null,
      },
    });
    return { org, invoiceId, transmissionId: transmission.id, paInvoiceId };
  }

  beforeAll(async () => {
    app = await bootTestApp({ env: { EINVOICE_CREDENTIALS_KEYS: KEYRING }, paPort: fake, disableThrottle: true });
    jobModule = await import("./transmission-poll.job");
    pollModule = await import("./transmission-poll.service");
    dispatchJobModule = await import("./transmission-dispatch.job");
    sharedOrg = await newOrg("PollShared");
    await connect(sharedOrg);
    otherOrg = await newOrg("PollOther");
    await connect(otherOrg);
  });

  afterAll(async () => {
    await app?.stop();
  });

  // Chaque cas part d'un état propre : les lignes SUBMITTED des cas précédents ne sont plus relues par le rattrapage.
  beforeEach(async () => {
    fake.calls.listEvents.length = 0;
    await app.basePrisma.invoiceTransmission.updateMany({
      where: { status: "SUBMITTED" },
      data: { status: "FAILED", reasonCode: "PRECHECK", paInvoiceId: null },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("tracer : la PA dit Déposée, le relevé l'applique et le détail de la facture le montre", async () => {
    const sub = await submitted();
    const events = lifecycle(sub.paInvoiceId, ["200"]);
    fake.push(...events);

    await job().run();

    const detail = await detailOf(sub.org, sub.invoiceId);
    expect(detail).toMatchObject({ id: sub.transmissionId, status: "DEPOSITED", lifecycleCode: "200", canRetry: false });
    expect(detail?.events[0]).toMatchObject({ kind: "PA_LIFECYCLE", lifecycleCode: "200" });
    expect(await cursorOf(sub.org.orgId)).toBe(BigInt(events[0].paEventId));
    expect((await rowOf(sub.transmissionId)).status).toBe("DEPOSITED");
  });

  it("tracer : l'écho 212 de la PA suivi d'un 205 est stocké et le détail reste Encaissée (D-04, D-05)", async () => {
    const sub = await submitted({ status: "DEPOSITED" });
    await app.basePrisma.invoiceCollectionNotice.create({
      data: {
        orgId: sub.org.orgId,
        invoiceId: sub.invoiceId,
        transmissionId: sub.transmissionId,
        status: "SENT",
        reportedData: [{ vatRatePercent: "20", amount: "120.00" }],
        paidOn: "2026-11-26",
      },
    });
    fake.push(...lifecycle(sub.paInvoiceId, ["212", "205"]));

    await job().run();

    const echo = await app.basePrisma.invoiceTransmissionEvent.findMany({
      where: { transmissionId: sub.transmissionId, kind: "PA_LIFECYCLE", lifecycleCode: "212" },
    });
    expect(echo).toHaveLength(1);
    // Dernier code gagnant : le 205 postérieur écrase le code de la transmission, pas l'événement 212 stocké.
    expect((await rowOf(sub.transmissionId)).lifecycleCode).toBe("205");
    const detail = await detailOf(sub.org, sub.invoiceId);
    expect(detail).toMatchObject({ lifecycleCode: "205", collection: { state: "CONFIRMED", canResend: false } });
  });

  const eventsOf = (transmissionId: string) =>
    app.basePrisma.invoiceTransmissionEvent.findMany({ where: { transmissionId, paEventId: { not: null } } });
  const setConnection = (orgId: string, data: Record<string, unknown>) =>
    app.basePrisma.eInvoiceConnection.update({ where: { orgId }, data });

  describe("pages, idempotence, factures inconnues", () => {
    it("2 500 événements : pages de POLL_PAGE_SIZE, curseur sur le dernier, relecture sans doublon et depuis le curseur", async () => {
      const sub = await submitted();
      const start = await cursorOf(sub.org.orgId);
      const before = lifecycle("unknown-bulk", Array(1200).fill("200"));
      const real = lifecycle(sub.paInvoiceId, ["200"]);
      const after = lifecycle("unknown-bulk", Array(1299).fill("200"));
      fake.push(...before, ...real, ...after);
      const first = Number(before[0].paEventId);
      const last = after[after.length - 1].paEventId;
      const size = pollModule.POLL_PAGE_SIZE;
      const pages = Math.ceil(2500 / size);
      expect(pages).toBeLessThanOrEqual(pollModule.MAX_POLL_PAGES);

      await service().pollOrg(sub.org.orgId, new Date());

      expect(fake.calls.listEvents).toEqual([
        start === null ? null : start.toString(),
        ...Array.from({ length: pages - 1 }, (_, index) => String(first + (index + 1) * size - 1)),
      ]);
      expect(await cursorOf(sub.org.orgId)).toBe(BigInt(last));
      expect(await eventsOf(sub.transmissionId)).toHaveLength(1);

      fake.calls.listEvents.length = 0;
      await service().pollOrg(sub.org.orgId, new Date());
      expect(fake.calls.listEvents).toEqual([last]);
      await service().pollAll(new Date());
      expect(await eventsOf(sub.transmissionId)).toHaveLength(1);
      expect((await rowOf(sub.transmissionId)).status).toBe("DEPOSITED");
    });

    it("une page lente (plus de 5 s dans la transaction) est quand même écrite, le curseur avance", async () => {
      const sub = await submitted();
      const events = lifecycle(sub.paInvoiceId, ["200"]);
      fake.push(...events);
      const writer = app._nestApp.get(TransmissionEventsWriter) as TransmissionEventsWriter;
      const original = writer.applyPaEvents.bind(writer);
      vi.spyOn(writer, "applyPaEvents").mockImplementation(async (tx, ref, page) => {
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        await original(tx, ref, page);
      });

      await service().pollOrg(sub.org.orgId, new Date());

      expect((await rowOf(sub.transmissionId)).status).toBe("DEPOSITED");
      expect(await cursorOf(sub.org.orgId)).toBe(BigInt(events[0].paEventId));
    }, 30_000);

    it("06 POSTFIX M5 : une page touchant plusieurs transmissions les applique dans l'ordre croissant des identifiants", async () => {
      const subs = [await submitted(), await submitted(), await submitted(), await submitted(), await submitted()];
      // Événements poussés dans l'ordre inverse de création : seul un tri explicite par id donne l'ordre croissant.
      for (const sub of [...subs].reverse()) fake.push(...lifecycle(sub.paInvoiceId, ["200"]));
      const writer = app._nestApp.get(TransmissionEventsWriter) as TransmissionEventsWriter;
      const original = writer.applyPaEvents.bind(writer);
      const applied: string[] = [];
      vi.spyOn(writer, "applyPaEvents").mockImplementation(async (tx, ref, page) => {
        applied.push(ref.transmissionId);
        await original(tx, ref, page);
      });

      await service().pollOrg(sharedOrg.orgId, new Date());

      const expected = subs.map((sub) => sub.transmissionId).sort();
      expect(applied).toEqual(expected);
    });

    it("événement illisible : l'événement lisible est appliqué, le curseur franchit l'illisible, un avertissement est journalisé", async () => {
      const sub = await submitted();
      const [ok] = lifecycle(sub.paInvoiceId, ["200"]);
      const unreadable: PaEvent = {
        ...lifecycle(sub.paInvoiceId, ["200"])[0],
        kind: "OTHER",
        lifecycleCode: null,
        rawCode: "kessel:unreadable",
      };
      const page = { events: [ok, unreadable], lastCursor: unreadable.paEventId, hasMore: false, unreadableEvents: 1 };
      vi.spyOn(fake, "listEvents").mockResolvedValueOnce({ kind: "OK", value: page });
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      await service().pollOrg(sub.org.orgId, new Date());

      expect((await rowOf(sub.transmissionId)).status).toBe("DEPOSITED");
      expect(await cursorOf(sub.org.orgId)).toBe(BigInt(unreadable.paEventId));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("illisible"));
    });

    it("lecture réessayable : le relevé s'arrête sans bruit sur le curseur mais journalise le code", async () => {
      const before = await cursorOf(sharedOrg.orgId);
      vi.spyOn(fake, "listEvents").mockResolvedValueOnce({ kind: "RETRYABLE", code: "MALFORMED" });
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      await service().pollOrg(sharedOrg.orgId, new Date());

      expect(await cursorOf(sharedOrg.orgId)).toBe(before);
      expect(warn).toHaveBeenCalledWith("Relevé PA incomplet (MALFORMED)");
    });

    it("facture inconnue de Kessel : rien de créé, curseur avancé", async () => {
      const sub = await submitted();
      const events = lifecycle("pa-inconnue-autre-outil", ["200", "205"]);
      fake.push(...events);

      await service().pollOrg(sub.org.orgId, new Date());

      expect(await cursorOf(sub.org.orgId)).toBe(BigInt(events[1].paEventId));
      expect(await eventsOf(sub.transmissionId)).toHaveLength(0);
      expect((await rowOf(sub.transmissionId)).status).toBe("SUBMITTED");
    });

    it("page vide avec has_more vrai : une seule lecture, pas de boucle", async () => {
      const cursor = String(await cursorOf(sharedOrg.orgId));
      const spy = vi
        .spyOn(fake, "listEvents")
        .mockResolvedValue({ kind: "OK", value: { events: [], lastCursor: cursor, hasMore: true } });

      await service().pollOrg(sharedOrg.orgId, new Date());

      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("PA qui annonce des pages sans fin : au plus MAX_POLL_PAGES lectures par passage", async () => {
      const base = nextPaEventId;
      nextPaEventId += pollModule.MAX_POLL_PAGES + 10;
      let call = 0;
      const spy = vi.spyOn(fake, "listEvents").mockImplementation(async () => {
        call += 1;
        const id = String(base + call);
        const [event] = fakeLifecycleEvents("pa-sans-fin", ["200"], base + call);
        return { kind: "OK", value: { events: [event], lastCursor: id, hasMore: true } };
      });

      await service().pollOrg(sharedOrg.orgId, new Date());

      expect(spy).toHaveBeenCalledTimes(pollModule.MAX_POLL_PAGES);
      expect(await cursorOf(sharedOrg.orgId)).toBe(BigInt(base + pollModule.MAX_POLL_PAGES));
    });
  });

  describe("portée du compte", () => {
    it("transmission CONNECTION_REPLACED : événement ni stocké ni appliqué, curseur avancé", async () => {
      const sub = await submitted();
      await app.basePrisma.invoiceTransmission.update({
        where: { id: sub.transmissionId },
        data: { status: "FAILED", reasonCode: "CONNECTION_REPLACED" },
      });
      const events = lifecycle(sub.paInvoiceId, ["200"]);
      fake.push(...events);

      await service().pollOrg(sub.org.orgId, new Date());

      expect(await eventsOf(sub.transmissionId)).toHaveLength(0);
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "FAILED", reasonCode: "CONNECTION_REPLACED" });
      expect(await cursorOf(sub.org.orgId)).toBe(BigInt(events[0].paEventId));
    });

    it("remplacement de compte pendant le passage : la page est annulée, l'ancien curseur n'est pas réécrit", async () => {
      const sub = await submitted();
      const previous = await cursorOf(sub.org.orgId);
      fake.push(...lifecycle(sub.paInvoiceId, ["200"]));
      const original = fake.listEvents.bind(fake);
      vi.spyOn(fake, "listEvents").mockImplementation(async (creds, query) => {
        const result = await original(creds, query);
        await setConnection(sub.org.orgId, { env: "production", lastEventId: null });
        return result;
      });

      await service().pollOrg(sub.org.orgId, new Date());

      expect(await cursorOf(sub.org.orgId)).toBeNull();
      expect(await eventsOf(sub.transmissionId)).toHaveLength(0);
      expect((await rowOf(sub.transmissionId)).status).toBe("SUBMITTED");
      await setConnection(sub.org.orgId, { env: "sandbox", lastEventId: previous });
    });

    it("un événement portant l'identifiant PA d'une autre org ne touche jamais sa transmission", async () => {
      const mine = await submitted();
      const theirs = await submitted({ org: otherOrg });
      fake.push(...lifecycle(theirs.paInvoiceId, ["200"]));

      await service().pollOrg(mine.org.orgId, new Date());

      expect((await rowOf(theirs.transmissionId)).status).toBe("SUBMITTED");
      expect(await eventsOf(theirs.transmissionId)).toHaveLength(0);
    });
  });

  describe("rattrapage par facture", () => {
    const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * MINUTE_MS);

    // 07.1-19 R4 : le curseur est posé ici, pas hérité des cas précédents. Il dépasse tout identifiant d'événement
    // « manqué » construit dans ce bloc, quel que soit le cas lancé (seul avec -t ou dans le fichier entier) ; le
    // curseur d'avant est rendu après chaque cas, les blocs suivants le retrouvent tel que le fichier entier le laisse.
    const CATCH_UP_CURSOR = 100_000n;
    let previousCursor: bigint | null = null;
    beforeEach(async () => {
      previousCursor = await cursorOf(sharedOrg.orgId);
      await setConnection(sharedOrg.orgId, { lastEventId: CATCH_UP_CURSOR });
    });
    afterEach(async () => {
      await setConnection(sharedOrg.orgId, { lastEventId: previousCursor });
    });

    it("événement manqué (identifiant sous le curseur) : relu par identifiant PA, stocké une seule fois", async () => {
      const sub = await submitted({ submitStartedAt: minutesAgo(40) });
      const old = fakeLifecycleEvents(sub.paInvoiceId, ["200"], 5 + nextPaInvoice);
      fake.push(...old);
      expect(BigInt(old[0].paEventId)).toBeLessThan((await cursorOf(sub.org.orgId)) ?? 0n);

      await job().run();
      await job().run();

      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "DEPOSITED", lifecycleCode: "200" });
      expect(await eventsOf(sub.transmissionId)).toHaveLength(1);
    });

    it("ligne Déposée sans événement depuis plus de 30 min : relue par identifiant PA, un rejet manqué la passe REJECTED avec son motif (06 IN-06)", async () => {
      const sub = await submitted({ submitStartedAt: minutesAgo(40), status: "DEPOSITED" });
      await app.basePrisma.invoiceTransmission.update({ where: { id: sub.transmissionId }, data: { lifecycleCode: "200" } });
      const missed = fakeLifecycleEvents(sub.paInvoiceId, ["200", "213"], 5 + nextPaInvoice);
      fake.push(missed[0], { ...missed[1], reason: "Facture rejetée par le destinataire" });
      expect(BigInt(missed[1].paEventId)).toBeLessThan((await cursorOf(sub.org.orgId)) ?? 0n);

      await service().pollOrg(sub.org.orgId, new Date());

      expect(await rowOf(sub.transmissionId)).toMatchObject({
        status: "REJECTED",
        lifecycleCode: "213",
        paReason: "Facture rejetée par le destinataire",
      });
    });

    it("borné : 20 lignes par passage, marqueur à 6 h, lignes récentes jamais relues, lignes déposées relues dans la même borne", async () => {
      const due: Submitted[] = [];
      for (let index = 0; index < 25; index += 1) due.push(await submitted({ submitStartedAt: minutesAgo(40) }));
      const recent = await submitted({ submitStartedAt: minutesAgo(10) });
      const deposited = await submitted({ submitStartedAt: minutesAgo(40), status: "DEPOSITED" });
      const spy = vi.spyOn(fake, "listInvoiceEvents");
      const now = new Date();

      await service().pollOrg(sharedOrg.orgId, now);
      expect(spy).toHaveBeenCalledTimes(pollModule.BACKFILL_BATCH);
      const marked = await app.basePrisma.invoiceTransmission.findMany({
        where: { id: { in: due.map((row) => row.transmissionId) }, nextAttemptAt: { not: null } },
      });
      expect(marked).toHaveLength(pollModule.BACKFILL_BATCH);
      for (const row of marked) {
        expect(row.nextAttemptAt?.getTime()).toBe(now.getTime() + pollModule.BACKFILL_RECHECK_MS);
      }

      spy.mockClear();
      await service().pollOrg(sharedOrg.orgId, now);
      // 5 lignes SUBMITTED restantes et la ligne DEPOSITED (la plus récente des échues) : 6 lectures, sous la borne de 20.
      expect(spy).toHaveBeenCalledTimes(6);
      const read = spy.mock.calls.map((call) => call[1]);
      expect(read).not.toContain(recent.paInvoiceId);
      expect(read).toContain(deposited.paInvoiceId);
    });

    it("identifiants refusés au rattrapage : connexion BLOCKED, rattrapage arrêté", async () => {
      await submitted({ submitStartedAt: minutesAgo(40) });
      await submitted({ submitStartedAt: minutesAgo(41) });
      const spy = vi.spyOn(fake, "listInvoiceEvents").mockResolvedValue({ kind: "AUTH_FAILED" });

      await service().pollOrg(sharedOrg.orgId, new Date());

      expect(spy).toHaveBeenCalledTimes(1);
      const connection = await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: sharedOrg.orgId } });
      expect(connection.status).toBe("BLOCKED");
      await setConnection(sharedOrg.orgId, { status: "ACTIVE" });
    });

    it("erreur réessayable au rattrapage : arrêt, marqueur intact", async () => {
      const first = await submitted({ submitStartedAt: minutesAgo(40) });
      await submitted({ submitStartedAt: minutesAgo(41) });
      const spy = vi.spyOn(fake, "listInvoiceEvents").mockResolvedValue({ kind: "RETRYABLE", code: "UNAVAILABLE" });

      await service().pollOrg(sharedOrg.orgId, new Date());

      expect(spy).toHaveBeenCalledTimes(1);
      expect((await rowOf(first.transmissionId)).nextAttemptAt).toBeNull();
    });

    it("le marqueur ne déclenche aucun envoi : une ligne SUBMITTED à nextAttemptAt échu n'est pas réclamée", async () => {
      const sub = await submitted({ submitStartedAt: minutesAgo(5) });
      await app.basePrisma.invoiceTransmission.update({
        where: { id: sub.transmissionId },
        data: { nextAttemptAt: minutesAgo(1) },
      });
      fake.calls.submit.length = 0;

      await dispatchJob().run();

      expect(fake.calls.submit).toHaveLength(0);
      expect((await rowOf(sub.transmissionId)).status).toBe("SUBMITTED");
    });
  });

  describe("issues de la PA", () => {
    it("200 puis 213 avec motif : REJECTED, motif borné à 500, un 200 tardif ne change rien", async () => {
      const sub = await submitted();
      const [deposited, rejected] = lifecycle(sub.paInvoiceId, ["200", "213"]);
      fake.push(deposited, { ...rejected, reason: `  ${"é".repeat(600)}  ` });
      await service().pollOrg(sub.org.orgId, new Date());

      const row = await rowOf(sub.transmissionId);
      expect(row).toMatchObject({ status: "REJECTED", lifecycleCode: "213" });
      expect(Array.from(row.paReason ?? "")).toHaveLength(500);

      fake.push(...lifecycle(sub.paInvoiceId, ["200"]));
      await service().pollOrg(sub.org.orgId, new Date());
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "REJECTED", lifecycleCode: "213" });
    });

    it("événement ancien arrivé en retard : le code de cycle de vie ne recule pas, un état terminal n'est pas écrasé", async () => {
      const sub = await submitted();
      const [deposited, late, accepted, after] = lifecycle(sub.paInvoiceId, ["200", "201", "205", "207"]);
      fake.push(deposited, accepted);
      await service().pollOrg(sub.org.orgId, new Date());
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "DEPOSITED", lifecycleCode: "205" });

      const writer = app._nestApp.get(TransmissionEventsWriter) as TransmissionEventsWriter;
      const ref = { orgId: sub.org.orgId, transmissionId: sub.transmissionId };
      await app.basePrisma.$transaction((tx) => writer.applyPaEvents(tx, ref, [late]));
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "DEPOSITED", lifecycleCode: "205" });

      await app.basePrisma.invoiceTransmission.update({ where: { id: sub.transmissionId }, data: { status: "REJECTED", lifecycleCode: "213" } });
      await app.basePrisma.$transaction((tx) => writer.applyPaEvents(tx, ref, [after]));
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "REJECTED", lifecycleCode: "213" });
    });

    describe("date du dernier événement (06 POSTFIX M2, M3)", () => {
      const hoursAgo = (hours: number): Date => new Date(Date.now() - hours * 60 * MINUTE_MS);
      const apply = (sub: Submitted, events: PaEvent[]) => {
        const writer = app._nestApp.get(TransmissionEventsWriter) as TransmissionEventsWriter;
        return app.basePrisma.$transaction((tx) =>
          writer.applyPaEvents(tx, { orgId: sub.org.orgId, transmissionId: sub.transmissionId }, events),
        );
      };

      it("date PA illisible : l'événement est stocké à sa réception, le statut et lastEventAt ne bougent pas", async () => {
        const sub = await submitted();
        const previous = hoursAgo(5);
        await app.basePrisma.invoiceTransmission.update({ where: { id: sub.transmissionId }, data: { lastEventAt: previous } });
        const [base] = lifecycle(sub.paInvoiceId, ["200"]);
        const unreadable: PaEvent = { ...base, kind: "OTHER", lifecycleCode: null, rawCode: "kessel:unreadable", occurredAt: "" };
        const before = Date.now();

        await apply(sub, [unreadable]);

        const [stored] = await eventsOf(sub.transmissionId);
        expect(stored).toMatchObject({ kind: "PA_OTHER", paEventId: unreadable.paEventId });
        expect(stored.occurredAt.getTime()).toBeGreaterThanOrEqual(before);
        expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "SUBMITTED", lastEventAt: previous });
      });

      it("événement lisible plus ancien que lastEventAt : lastEventAt ne recule pas", async () => {
        const sub = await submitted();
        const current = hoursAgo(1);
        await app.basePrisma.invoiceTransmission.update({ where: { id: sub.transmissionId }, data: { lastEventAt: current } });
        const [base] = lifecycle(sub.paInvoiceId, ["200"]);

        await apply(sub, [{ ...base, occurredAt: hoursAgo(49).toISOString() }]);

        expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "DEPOSITED", lastEventAt: current });
      });

      it("événement lisible plus récent que lastEventAt : lastEventAt avance à sa date", async () => {
        const sub = await submitted();
        await app.basePrisma.invoiceTransmission.update({ where: { id: sub.transmissionId }, data: { lastEventAt: hoursAgo(3) } });
        const [base] = lifecycle(sub.paInvoiceId, ["200"]);
        const newer = hoursAgo(1);

        await apply(sub, [{ ...base, occurredAt: newer.toISOString() }]);

        expect((await rowOf(sub.transmissionId)).lastEventAt).toEqual(newer);
      });
    });

    it("200, 205, 210 : REFUSED", async () => {
      const sub = await submitted();
      fake.push(...lifecycle(sub.paInvoiceId, ["200", "205", "210"]));
      await service().pollOrg(sub.org.orgId, new Date());
      expect(await rowOf(sub.transmissionId)).toMatchObject({ status: "REFUSED", lifecycleCode: "210" });
    });

    it("rejet de plateforme après acceptation : REJECTED", async () => {
      const sub = await submitted();
      fake.push(...lifecycle(sub.paInvoiceId, ["200", "PLATFORM_REJECTED"]));
      await service().pollOrg(sub.org.orgId, new Date());
      expect((await rowOf(sub.transmissionId)).status).toBe("REJECTED");
    });

    it("code de bord fr:220 : stocké tel quel comme autre événement, statut inchangé", async () => {
      const sub = await submitted();
      const [event] = lifecycle(sub.paInvoiceId, ["200"]);
      fake.push({ ...event, kind: "OTHER", lifecycleCode: null, rawCode: "fr:220" });
      await service().pollOrg(sub.org.orgId, new Date());

      const stored = await eventsOf(sub.transmissionId);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ kind: "PA_OTHER", rawCode: "fr:220", lifecycleCode: null });
      expect((await rowOf(sub.transmissionId)).status).toBe("SUBMITTED");
    });
  });

  describe("erreurs et connexions", () => {
    it("identifiants refusés au relevé : connexion BLOCKED, curseur inchangé", async () => {
      const before = await cursorOf(sharedOrg.orgId);
      vi.spyOn(fake, "listEvents").mockResolvedValue({ kind: "AUTH_FAILED" });

      await service().pollOrg(sharedOrg.orgId, new Date());

      const connection = await app.basePrisma.eInvoiceConnection.findUniqueOrThrow({ where: { orgId: sharedOrg.orgId } });
      expect(connection.status).toBe("BLOCKED");
      expect(connection.lastEventId).toBe(before);
      await setConnection(sharedOrg.orgId, { status: "ACTIVE" });
    });

    it("erreur réessayable : curseur inchangé, les autres orgs sont relevées au même passage", async () => {
      const mine = await submitted();
      const theirs = await submitted({ org: otherOrg });
      fake.push(...lifecycle(mine.paInvoiceId, ["200"]), ...lifecycle(theirs.paInvoiceId, ["200"]));
      const cursors = [await cursorOf(mine.org.orgId), await cursorOf(theirs.org.orgId)];
      vi.spyOn(fake, "listEvents").mockResolvedValueOnce({ kind: "RETRYABLE", code: "UNAVAILABLE" });

      await service().pollAll(new Date());

      const statuses = [(await rowOf(mine.transmissionId)).status, (await rowOf(theirs.transmissionId)).status];
      expect(statuses.filter((status) => status === "DEPOSITED")).toHaveLength(1);
      const after = [await cursorOf(mine.org.orgId), await cursorOf(theirs.org.orgId)];
      expect(after.filter((cursor, index) => cursor === cursors[index])).toHaveLength(1);

      vi.restoreAllMocks();
      await service().pollAll(new Date());
      expect((await rowOf(mine.transmissionId)).status).toBe("DEPOSITED");
      expect((await rowOf(theirs.transmissionId)).status).toBe("DEPOSITED");
    });

    it.each(["BLOCKED", "DISCONNECTED"] as const)("connexion %s : jamais relevée", async (status) => {
      const theirs = await submitted({ org: otherOrg });
      fake.push(...lifecycle(theirs.paInvoiceId, ["200"]));
      const before = await cursorOf(otherOrg.orgId);
      await setConnection(otherOrg.orgId, { status });

      await service().pollAll(new Date());
      await service().pollOrg(otherOrg.orgId, new Date());

      expect((await rowOf(theirs.transmissionId)).status).toBe("SUBMITTED");
      expect(await cursorOf(otherOrg.orgId)).toBe(before);
      await setConnection(otherOrg.orgId, { status: "ACTIVE" });
      await service().pollOrg(otherOrg.orgId, new Date());
    });
  });
});

