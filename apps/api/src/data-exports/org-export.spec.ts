import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import { Logger } from "@nestjs/common";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { EXPORT_MANIFEST } from "./export-manifest";
import { ExportRunner } from "./export-runner";
import { staleAfterMs } from "./export-timing";
import { addJsonValueEntry, type ZipStream } from "./export-zip";
import { addMember, setActive, signup, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e export RGPD de l'organisation (RGPD-01) — Postgres réel, stockage objet en mémoire (StorageStub).

const BOOT_TIMEOUT_MS = 180_000;
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 200;
const POLL_TIMEOUT_MS = 30_000;
const MS_PER_DAY = 86_400_000;
const EXPORT_TTL_DAYS = 7;
const SECRET_KEY_PATTERN = /hash|secret|token|password/i;
const SECRET_MARKER = "SECRET-MARKER";
const OTHER_ORG_MARKER = "other-org-marker";
const PAGINATION_ROWS = 1250;
const MS_PER_HOUR = 3_600_000;
const INCOMPRESSIBLE_ROWS = 3000;
const UPLOAD_FAILURE_DELAY_MS = 300;
const STALE_AGE_MS = 20 * 60_000;
const SHORT_TIMEOUT_MS = 300;
const SHORT_GRACE_MS = 50;
const JSON_ROWS = 230;
const ABORT_SETTLE_MS = 600;
const SOURCE_END_DELAY_MS = 400;

describe("e2e export RGPD (RGPD-01 — real PG)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let contactEmail: string;
  let otherOwner: SignedUp;
  let emptyOwner: SignedUp;
  let member: SignedUp;

  const listExports = async (cookie: string): Promise<OrgExportListDto> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as OrgExportListDto;
  };

  const waitForDone = async (cookie: string, exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const found = (await listExports(cookie)).rgpd.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé en ${POLL_TIMEOUT_MS} ms`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };

  const requestArchive = async (cookie: string): Promise<Record<string, Uint8Array>> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect((await waitForDone(cookie, created.id)).status).toBe("DONE");
    const download = await fetch(`${app.baseUrl}${EXPORTS}/${created.id}/download`, { headers: { cookie } });
    expect(download.status).toBe(200);
    return unzipSync(new Uint8Array(await download.arrayBuffer()));
  };
  const readJson = <T>(files: Record<string, Uint8Array>, name: string): T =>
    JSON.parse(strFromU8(files[name])) as T;
  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const collectKeys = (value: unknown, found: Set<string>): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectKeys(item, found);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, nested] of Object.entries(value)) {
        found.add(key);
        collectKeys(nested, found);
      }
    }
  };

  // Une ligne par modèle sensible : clés d'API, secret de webhook, jeton de portail, empreintes de lien.
  const seedFullOrg = async (targetOrgId: string, contactId: string, dealId: string): Promise<void> => {
    const proposal = await app.basePrisma.proposal.create({
      data: { orgId: targetOrgId, dealId, title: "Proposition", bodyJson: {}, shareTokenHash: `${SECRET_MARKER}-share-${targetOrgId}` },
    });
    await app.basePrisma.quoteLine.create({
      data: { proposalId: proposal.id, description: "Ligne de devis", unitPrice: 100, position: 0 },
    });
    const project = await app.basePrisma.project.create({
      data: { orgId: targetOrgId, dealId, proposalId: proposal.id, title: "Projet", budgetSnapshot: {} },
    });
    await app.basePrisma.task.create({ data: { projectId: project.id, title: "Tâche", position: 0 } });
    const invoice = await app.basePrisma.invoice.create({ data: { orgId: targetOrgId, projectId: project.id } });
    await app.basePrisma.invoiceLine.create({
      data: { invoiceId: invoice.id, description: "Ligne de facture", quantity: 1, unitPrice: 50, position: 0 },
    });
    await app.basePrisma.payment.create({
      data: {
        orgId: targetOrgId,
        stripePaymentIntentId: `pi_${targetOrgId}`,
        amountCents: 1000,
        paymentTokenHash: `${SECRET_MARKER}-payment-${targetOrgId}`,
        tokenKid: `${SECRET_MARKER}-kid`,
      },
    });
    await app.basePrisma.apiKey.create({
      data: { orgId: targetOrgId, name: "Clé", keyHash: `${SECRET_MARKER}-key-${targetOrgId}`, prefix: "ksl_live_abcd1234" },
    });
    await app.basePrisma.webhookEndpoint.create({
      data: { orgId: targetOrgId, url: "https://example.com/hook", secret: `${SECRET_MARKER}-webhook`, events: ["deal.won"] },
    });
    await app.basePrisma.portalSession.create({
      data: { contactId, tokenHash: `${SECRET_MARKER}-portal-${targetOrgId}`, expiresAt: new Date(Date.now() + 3_600_000) },
    });
  };

  const post = (cookie: string) => fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie } });
  const download = (cookie: string, id: string) =>
    fetch(`${app.baseUrl}${EXPORTS}/${id}/download`, { headers: { cookie } });
  const errorCode = async (res: Response): Promise<string> => ((await res.json()) as { code: string }).code;
  // downloadedAt s'écrit à `finish` de la réponse, juste après l'envoi : on l'attend au lieu de supposer l'ordre.
  const waitForDownloaded = async (id: string): Promise<void> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while ((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } })).downloadedAt === null) {
      if (Date.now() > deadline) throw new Error(`downloadedAt jamais écrit pour ${id}`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS / 4));
    }
  };
  const countActive = (targetOrgId: string): Promise<number> =>
    app.basePrisma.orgExport.count({ where: { orgId: targetOrgId, status: { in: ["PENDING", "RUNNING"] } } });
  const waitForIdle = async (targetOrgId: string): Promise<void> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while ((await countActive(targetOrgId)) > 0) {
      if (Date.now() > deadline) throw new Error("exports toujours en cours");
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };
  // Bloque la file de génération : les exports demandés restent PENDING jusqu'à la libération.
  const holdRunner = (): (() => void) => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    app._nestApp.get(ExportRunner).enqueue({ id: "test-gate", run: () => gate });
    return release;
  };
  const createDoneExport = async (cookie: string): Promise<string> => {
    const res = await post(cookie);
    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect((await waitForDone(cookie, created.id)).status).toBe("DONE");
    return created.id;
  };

  let exportId = "";

  beforeAll(async () => {
    app = await bootTestApp();
    owner = await signup(app, "exp-owner");
    otherOwner = await signup(app, "exp-other");
    emptyOwner = await signup(app, "exp-empty");
    orgId = await orgIdOf(owner.userId);
    member = await signup(app, "exp-member");
    await addMember(app, owner.cookie, orgId, member.userId, "member");
    await setActive(app, member.cookie, orgId);
    contactEmail = `client+${Date.now()}@example.com`;
    const contact = await app.basePrisma.contact.create({
      data: { orgId, name: "Client Export", email: contactEmail },
    });
    const deal = await app.basePrisma.deal.create({ data: { orgId, contactId: contact.id, title: "Deal Export" } });
    await seedFullOrg(orgId, contact.id, deal.id);

    const otherOrgId = await orgIdOf(otherOwner.userId);
    const otherContact = await app.basePrisma.contact.create({
      data: { orgId: otherOrgId, name: OTHER_ORG_MARKER, email: `${OTHER_ORG_MARKER}@example.com` },
    });
    const otherDeal = await app.basePrisma.deal.create({
      data: { orgId: otherOrgId, contactId: otherContact.id, title: OTHER_ORG_MARKER },
    });
    await seedFullOrg(otherOrgId, otherContact.id, otherDeal.id);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("(a) POST répond 202 PENDING, puis l'export passe DONE avec sizeBytes et expiresAt = fin + 7 jours", async () => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie: owner.cookie } });

    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    expect(created.status).toBe("PENDING");
    exportId = created.id;

    const done = await waitForDone(owner.cookie, exportId);
    expect(done.status).toBe("DONE");
    expect(done.sizeBytes).toBeGreaterThan(0);
    expect(done.finishedAt).not.toBeNull();
    expect(new Date(done.expiresAt as string).getTime() - new Date(done.finishedAt as string).getTime()).toBe(
      EXPORT_TTL_DAYS * MS_PER_DAY,
    );
  });

  it("(b) GET download renvoie le ZIP des données et prouve le téléchargement (downloadedAt, deletionExportReady)", async () => {
    const before = await listExports(owner.cookie);
    expect(before.rgpd[0].downloadedAt).toBeNull();
    expect(before.deletionExportReady).toBe(false);

    const res = await fetch(`${app.baseUrl}${EXPORTS}/${exportId}/download`, { headers: { cookie: owner.cookie } });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/zip");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="kessel-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(["manifest.json", "members.json", "contacts.json"]));
    const manifest = JSON.parse(strFromU8(files["manifest.json"])) as { excludedModels: { model: string; reason: string }[] };
    expect(manifest.excludedModels).toContainEqual({
      model: "OrgExport",
      reason: "Métadonnées des exports eux-mêmes ; l'archive n'est pas son propre contenu.",
    });
    const members = JSON.parse(strFromU8(files["members.json"])) as { email: string; role: string }[];
    expect(members).toHaveLength(2);
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: owner.email, role: "owner" }),
        expect.objectContaining({ email: member.email, role: "member" }),
      ]),
    );
    const contacts = JSON.parse(strFromU8(files["contacts.json"])) as { email: string }[];
    expect(contacts.map((contact) => contact.email)).toEqual([contactEmail]);

    await waitForDownloaded(exportId);
    const after = await listExports(owner.cookie);
    expect(after.rgpd[0].downloadedAt).not.toBeNull();
    expect(after.deletionExportReady).toBe(true);
  });

  it("W10-44 : le téléchargement force l'enregistrement (attachment, nosniff, no-store) et ne change que downloadedAt", async () => {
    const before = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: exportId } });

    const res = await fetch(`${app.baseUrl}${EXPORTS}/${exportId}/download`, { headers: { cookie: owner.cookie } });
    await res.arrayBuffer();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
    await waitForDownloaded(exportId);
    const after = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: exportId } });
    expect({ ...after, downloadedAt: null }).toEqual({ ...before, downloadedAt: null });
  });

  it("contient un fichier JSON par modèle inclus du manifeste, avec les lignes de l'org", async () => {
    const files = await requestArchive(owner.cookie);

    for (const entry of Object.values(EXPORT_MANIFEST)) {
      if (entry.include) expect(Object.keys(files)).toContain(`${entry.file}.json`);
    }
    for (const name of ["proposals", "quote-lines", "projects", "tasks", "invoices", "invoice-lines", "api-keys"]) {
      expect(readJson<unknown[]>(files, `${name}.json`), name).toHaveLength(1);
    }
    expect(readJson<{ id: string }[]>(files, "organization.json").map((row) => row.id)).toEqual([orgId]);
  });

  it("n'exporte aucune clé hash, secret, token ou password ni aucune valeur secrète", async () => {
    const files = await requestArchive(owner.cookie);

    const keys = new Set<string>();
    for (const [name, content] of Object.entries(files)) {
      const text = strFromU8(content);
      collectKeys(JSON.parse(text), keys);
      expect(text, name).not.toContain(SECRET_MARKER);
    }
    expect([...keys].filter((key) => SECRET_KEY_PATTERN.test(key))).toEqual([]);
  });

  it("n'exporte aucune ligne d'une seconde org", async () => {
    const files = await requestArchive(owner.cookie);

    for (const [name, content] of Object.entries(files)) {
      expect(strFromU8(content), name).not.toContain(OTHER_ORG_MARKER);
    }
  });

  it("donne [] pour chaque modèle d'une org sans données", async () => {
    const files = await requestArchive(emptyOwner.cookie);

    for (const entry of Object.values(EXPORT_MANIFEST)) {
      if (!entry.include || entry.scope.kind === "self") continue;
      expect(readJson<unknown[]>(files, `${entry.file}.json`), entry.file).toEqual([]);
    }
    expect(readJson<unknown[]>(files, "members.json")).toHaveLength(1);
  });

  it("trie par createdAt puis id, sans doublon ni perte au-delà d'un lot de 500", async () => {
    const createdAt = new Date("2020-01-01T00:00:00.000Z");
    await app.basePrisma.contact.createMany({
      data: [
        { id: "zz-contact", orgId, name: "Zz", email: "zz@example.com", createdAt },
        { id: "aa-contact", orgId, name: "Aa", email: "aa@example.com", createdAt },
      ],
    });
    await app.basePrisma.pricingItem.createMany({
      data: Array.from({ length: PAGINATION_ROWS }, (_, index) => ({
        id: `item-${String(index).padStart(5, "0")}`,
        orgId,
        name: `Prestation ${index}`,
        unitPrice: 10,
        createdAt,
      })),
    });

    const files = await requestArchive(owner.cookie);

    const contacts = readJson<{ id: string }[]>(files, "contacts.json");
    expect(contacts.slice(0, 2).map((row) => row.id)).toEqual(["aa-contact", "zz-contact"]);
    const items = readJson<{ id: string }[]>(files, "pricing-items.json").map((row) => row.id);
    expect(items).toHaveLength(PAGINATION_ROWS);
    expect(items).toEqual([...items].sort());
  });

  it("donne les mêmes fichiers JSON pour deux exports successifs d'une org inchangée", async () => {
    const first = await requestArchive(owner.cookie);
    const second = await requestArchive(owner.cookie);

    expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
    for (const name of Object.keys(first)) {
      if (name === "manifest.json") continue;
      expect(strFromU8(second[name]), name).toBe(strFromU8(first[name]));
    }
  });

  it("deux POST simultanés donnent un 202 et un 409 EXPORT_IN_PROGRESS, avec une seule ligne en cours", async () => {
    await waitForIdle(orgId);
    const release = holdRunner();
    try {
      const responses = await Promise.all([post(owner.cookie), post(owner.cookie)]);

      expect(responses.map((res) => res.status).sort()).toEqual([202, 409]);
      const conflict = responses.find((res) => res.status === 409) as Response;
      expect(await errorCode(conflict)).toBe("EXPORT_IN_PROGRESS");
      expect(await countActive(orgId)).toBe(1);
      expect((await post(owner.cookie)).status).toBe(409);
    } finally {
      release();
    }
    await waitForIdle(orgId);
  });

  it("un export PENDING répond 409 EXPORT_NOT_READY au téléchargement", async () => {
    await waitForIdle(orgId);
    const release = holdRunner();
    try {
      const created = (await (await post(owner.cookie)).json()) as OrgExportDto;

      const res = await download(owner.cookie, created.id);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("EXPORT_NOT_READY");
    } finally {
      release();
    }
    await waitForIdle(orgId);
  });

  it("un export dont expiresAt est atteint est expiré et répond 410 EXPORT_EXPIRED ; à une minute de l'échéance il se télécharge", async () => {
    const id = await createDoneExport(owner.cookie);
    await app.basePrisma.orgExport.update({ where: { id }, data: { expiresAt: new Date(Date.now() + 60_000) } });
    expect((await download(owner.cookie, id)).status).toBe(200);

    await app.basePrisma.orgExport.update({ where: { id }, data: { expiresAt: new Date() } });

    const list = await listExports(owner.cookie);
    expect(list.rgpd.find((item) => item.id === id)?.expired).toBe(true);
    const res = await download(owner.cookie, id);
    expect(res.status).toBe(410);
    expect(await errorCode(res)).toBe("EXPORT_EXPIRED");
  });

  it("l'export d'une autre org ou un id inconnu répondent 404 EXPORT_NOT_FOUND", async () => {
    const otherId = await createDoneExport(otherOwner.cookie);

    const crossOrg = await download(owner.cookie, otherId);
    const unknown = await download(owner.cookie, "00000000-0000-4000-8000-000000000000");

    expect(crossOrg.status).toBe(404);
    expect(await errorCode(crossOrg)).toBe("EXPORT_NOT_FOUND");
    expect(unknown.status).toBe(404);
    expect(await errorCode(unknown)).toBe("EXPORT_NOT_FOUND");
    expect((await listExports(owner.cookie)).rgpd.map((item) => item.id)).not.toContain(otherId);
  });

  it("un membre non owner reçoit 403 sur la liste, la demande et le téléchargement", async () => {
    const ownerExport = (await listExports(owner.cookie)).rgpd[0].id;

    const list = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie: member.cookie } });
    const request = await post(member.cookie);
    const file = await download(member.cookie, ownerExport);

    expect([list.status, request.status, file.status]).toEqual([403, 403, 403]);
    expect(await countActive(orgId)).toBe(0);
  });

  it("sans session, la liste, la demande et le téléchargement répondent 401", async () => {
    const list = await fetch(`${app.baseUrl}${EXPORTS}`);
    const request = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST" });
    const file = await fetch(`${app.baseUrl}${EXPORTS}/${exportId}/download`);

    expect([list.status, request.status, file.status]).toEqual([401, 401, 401]);
  });

  it("deletionExportReady exige un export DONE, téléchargé, non expiré et créé depuis moins de 24 h", async () => {
    const readyOf = async (): Promise<boolean> => (await listExports(otherOwner.cookie)).deletionExportReady;
    const otherOrgId = await orgIdOf(otherOwner.userId);
    await app.basePrisma.orgExport.deleteMany({ where: { orgId: otherOrgId } });
    const id = await createDoneExport(otherOwner.cookie);
    expect(await readyOf()).toBe(false);

    expect((await download(otherOwner.cookie, id)).status).toBe(200);
    await waitForDownloaded(id);
    expect(await readyOf()).toBe(true);

    await app.basePrisma.orgExport.update({ where: { id }, data: { createdAt: new Date(Date.now() - 25 * MS_PER_HOUR) } });
    expect(await readyOf()).toBe(false);

    await app.basePrisma.orgExport.update({ where: { id }, data: { createdAt: new Date(Date.now() - 23 * MS_PER_HOUR) } });
    expect(await readyOf()).toBe(true);

    await app.basePrisma.orgExport.update({ where: { id }, data: { expiresAt: new Date() } });
    expect(await readyOf()).toBe(false);
  });

  describe("échecs de génération", () => {
    type StorageDouble = {
      store: Map<string, Buffer>;
      putExportObject: (key: string, stream: Readable) => Promise<void>;
    };
    // Import dynamique : @kessel/proposals et le service lisent DATABASE_URL à l'import, fixée par bootTestApp.
    const storageDouble = async (): Promise<StorageDouble> => {
      const { StorageService } = await import("@kessel/proposals");
      return app._nestApp.get(StorageService) as StorageDouble;
    };

    const expectFailedThenRecovered = async (cookie: string, targetOrgId: string, failedId: string): Promise<void> => {
      const failed = await waitForDone(cookie, failedId);
      expect(failed.status).toBe("FAILED");
      expect(failed.errorCode).toBe("GENERATION_FAILED");
      expect(failed.sizeBytes).toBeNull();
      expect([...(await storageDouble()).store.keys()].filter((key) => key.includes(`exports/${targetOrgId}/${failedId}`))).toEqual([]);
      expect((await download(cookie, failedId)).status).toBe(409);
    };

    it("un envoi qui échoue pendant que la génération attend le vidage du flux termine l'export en FAILED sans bloquer la file", async () => {
      const emptyOrgId = await orgIdOf(emptyOwner.userId);
      await app.basePrisma.contact.createMany({
        data: Array.from({ length: INCOMPRESSIBLE_ROWS }, (_, index) => ({
          orgId: emptyOrgId,
          name: randomBytes(24).toString("hex"),
          email: `${randomBytes(12).toString("hex")}-${index}@example.com`,
        })),
      });
      const double = await storageDouble();
      const original = double.putExportObject;
      double.putExportObject = async () => {
        await new Promise((resolve) => setTimeout(resolve, UPLOAD_FAILURE_DELAY_MS));
        throw new Error("stockage indisponible");
      };
      let failedId: string;
      try {
        failedId = ((await (await post(emptyOwner.cookie)).json()) as OrgExportDto).id;
        await expectFailedThenRecovered(emptyOwner.cookie, emptyOrgId, failedId);
      } finally {
        double.putExportObject = original;
      }

      expect((await listExports(emptyOwner.cookie)).rgpd.find((item) => item.id === failedId)?.status).toBe("FAILED");
      await createDoneExport(emptyOwner.cookie);
    });

    it("une génération qui échoue après une entrée, avec un consommateur en pipe, termine l'export en FAILED et retire l'objet partiel", async () => {
      const emptyOrgId = await orgIdOf(emptyOwner.userId);
      const double = await storageDouble();
      const original = double.putExportObject;
      double.putExportObject = (key, stream) =>
        new Promise<void>((resolve, reject) => {
          const chunks: Buffer[] = [];
          const sink = new Writable({
            write(chunk: Buffer, _encoding, callback) {
              chunks.push(chunk);
              callback();
            },
          });
          sink.on("finish", () => {
            double.store.set(key, Buffer.concat(chunks));
            resolve();
          });
          sink.on("error", reject);
          stream.pipe(sink);
        });
      const { OrgExportService } = await import("./org-export.service");
      const service = app._nestApp.get(OrgExportService) as InstanceType<typeof OrgExportService>;
      const spy = vi.spyOn(service, "buildDataEntries").mockImplementation(async (_orgId: string, zip: ZipStream) => {
        await addJsonValueEntry(zip, "partial.json", { partial: true });
        throw new Error("génération interrompue");
      });
      try {
        const failedId = ((await (await post(emptyOwner.cookie)).json()) as OrgExportDto).id;
        await expectFailedThenRecovered(emptyOwner.cookie, emptyOrgId, failedId);
      } finally {
        spy.mockRestore();
        double.putExportObject = original;
      }

      await createDoneExport(emptyOwner.cookie);
    });
  });
  describe("robustesse (HIGH et MEDIUM de la revue de 04-13)", () => {
    type Double = {
      store: Map<string, Buffer>;
      putExportObject: (key: string, stream: Readable) => Promise<void>;
      getExportStream: (key: string) => Promise<Readable>;
      removeObjectKeys: (bucket: "signed" | "portal", keys: string[]) => Promise<void>;
    };
    type Timing = { generationTimeoutMs: number; uploadSettleGraceMs: number };
    const getDouble = async (): Promise<Double> => {
      const { StorageService } = await import("@kessel/proposals");
      return app._nestApp.get(StorageService) as Double;
    };
    const getService = async () => {
      const { OrgExportService } = await import("./org-export.service");
      return app._nestApp.get(OrgExportService) as InstanceType<typeof OrgExportService> & { timing: Timing };
    };
    const loggedErrors = (spy: { mock: { calls: unknown[][] } }): string =>
      spy.mock.calls.map((call) => String(call[0])).join("\n");
    const seedIncompressible = async (targetOrgId: string): Promise<void> => {
      await app.basePrisma.contact.createMany({
        data: Array.from({ length: INCOMPRESSIBLE_ROWS }, (_, index) => ({
          orgId: targetOrgId,
          name: randomBytes(24).toString("hex"),
          email: `${randomBytes(12).toString("hex")}-${index}@example.com`,
        })),
      });
    };

    it("A1 : un update FAILED qui lève est journalisé (nom et code, ni message ni clé) et la file traite l'export suivant", async () => {
      const failing = await signup(app, "exp-a1-failing");
      const next = await signup(app, "exp-a1-next");
      const failingOrgId = await orgIdOf(failing.userId);
      const service = await getService();
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const build = vi.spyOn(service, "buildDataEntries").mockImplementationOnce(async () => {
        throw new Error("génération interrompue");
      });
      await app.basePrisma.$executeRawUnsafe(`
        CREATE FUNCTION kessel_test_block_failed() RETURNS trigger AS $$
        BEGIN
          IF NEW."status" = 'FAILED' AND NEW."orgId" = '${failingOrgId}' THEN
            RAISE EXCEPTION 'SECRET-TRIGGER-MESSAGE exports/${failingOrgId}';
          END IF;
          RETURN NEW;
        END $$ LANGUAGE plpgsql`);
      await app.basePrisma.$executeRawUnsafe(
        `CREATE TRIGGER kessel_test_block_failed BEFORE UPDATE ON "OrgExport" FOR EACH ROW EXECUTE FUNCTION kessel_test_block_failed()`,
      );
      try {
        const failedId = ((await (await post(failing.cookie)).json()) as OrgExportDto).id;
        const nextId = ((await (await post(next.cookie)).json()) as OrgExportDto).id;

        expect((await waitForDone(next.cookie, nextId)).status).toBe("DONE");

        const logged = loggedErrors(errors);
        expect(logged).toContain(`Export ${failedId} : passage FAILED en échec`);
        expect(logged).not.toContain("SECRET-TRIGGER-MESSAGE");
        expect(logged).not.toContain("exports/");
      } finally {
        errors.mockRestore();
        build.mockRestore();
        await app.basePrisma.$executeRawUnsafe(`DROP TRIGGER kessel_test_block_failed ON "OrgExport"`);
        await app.basePrisma.$executeRawUnsafe(`DROP FUNCTION kessel_test_block_failed()`);
        await app.basePrisma.orgExport.updateMany({
          where: { orgId: failingOrgId, status: "RUNNING" },
          data: { status: "FAILED", errorCode: "GENERATION_FAILED" },
        });
      }
    });

    it("A2 : un export RUNNING plus vieux que le timeout ne bloque plus ; il passe FAILED INTERRUPTED et la nouvelle demande est acceptée", async () => {
      const stale = await signup(app, "exp-a2-stale");
      const staleOrgId = await orgIdOf(stale.userId);
      const old = await app.basePrisma.orgExport.create({
        data: {
          orgId: staleOrgId,
          kind: "RGPD",
          requestedBy: stale.userId,
          status: "RUNNING",
          createdAt: new Date(Date.now() - STALE_AGE_MS),
          startedAt: new Date(Date.now() - STALE_AGE_MS),
        },
      });

      const res = await post(stale.cookie);

      expect(res.status).toBe(202);
      const created = (await res.json()) as OrgExportDto;
      expect(created.id).not.toBe(old.id);
      const closed = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: old.id } });
      expect(closed.status).toBe("FAILED");
      expect(closed.errorCode).toBe("INTERRUPTED");
      expect(closed.finishedAt).not.toBeNull();
      expect((await waitForDone(stale.cookie, created.id)).status).toBe("DONE");
    });

    it("A2 : un export RUNNING récent bloque toujours la demande (409)", async () => {
      const recent = await signup(app, "exp-a2-recent");
      const recentOrgId = await orgIdOf(recent.userId);
      await app.basePrisma.orgExport.create({
        data: { orgId: recentOrgId, kind: "RGPD", requestedBy: recent.userId, status: "RUNNING", startedAt: new Date() },
      });

      const res = await post(recent.cookie);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("EXPORT_IN_PROGRESS");
    });

    describe("04 WR-01 : la demande RGPD respecte un export encore en file, comme la liste", () => {
      it("un PENDING plus vieux que le seuil, encore dans la file de ce processus, répond 409 et reste PENDING sans seconde ligne", async () => {
        const queued = await signup(app, "exp-wr01-queued");
        const queuedOrgId = await orgIdOf(queued.userId);
        const release = holdRunner();
        try {
          const id = ((await (await post(queued.cookie)).json()) as OrgExportDto).id;
          await app.basePrisma.orgExport.update({ where: { id }, data: { createdAt: new Date(Date.now() - STALE_AGE_MS) } });

          const res = await post(queued.cookie);

          expect(res.status).toBe(409);
          expect(await errorCode(res)).toBe("EXPORT_IN_PROGRESS");
          expect((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } })).status).toBe("PENDING");
          expect(await app.basePrisma.orgExport.count({ where: { orgId: queuedOrgId, kind: "RGPD" } })).toBe(1);
        } finally {
          release();
        }
        await waitForIdle(queuedOrgId);
      });

      it("un PENDING périmé absent de la file (orphelin d'un processus mort) est clos par la demande, qui en crée un nouveau", async () => {
        const orphaned = await signup(app, "exp-wr01-orphan");
        const orphanedOrgId = await orgIdOf(orphaned.userId);
        const orphan = await app.basePrisma.orgExport.create({
          data: {
            orgId: orphanedOrgId,
            kind: "RGPD",
            requestedBy: orphaned.userId,
            status: "PENDING",
            createdAt: new Date(Date.now() - STALE_AGE_MS),
          },
        });

        const res = await post(orphaned.cookie);

        expect(res.status).toBe(202);
        const created = (await res.json()) as OrgExportDto;
        expect(created.id).not.toBe(orphan.id);
        expect(await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: orphan.id } })).toMatchObject({
          status: "FAILED",
          errorCode: "INTERRUPTED",
        });
        expect((await waitForDone(orphaned.cookie, created.id)).status).toBe("DONE");
      });
    });

    describe("04 WR-02 et IN-03 : clôture des exports périmés par la liste", () => {
      it("un échec de closeStale est journalisé (nom et code, jamais le message) et la liste répond quand même avec les lignes", async () => {
        const failing = await signup(app, "exp-wr02-fails");
        const failingOrgId = await orgIdOf(failing.userId);
        const done = await app.basePrisma.orgExport.create({
          data: { orgId: failingOrgId, kind: "RGPD", requestedBy: failing.userId, status: "DONE" },
        });
        const service = await getService();
        const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const close = vi
          .spyOn(service as unknown as { closeStale: () => Promise<void> }, "closeStale")
          .mockRejectedValueOnce(Object.assign(new Error("SECRET-CLOSE-MESSAGE"), { code: "57P01" }));
        try {
          const list = await service.list(failingOrgId);

          expect(list.rgpd.map((item) => item.id)).toContain(done.id);
          expect(errors).toHaveBeenCalledTimes(1);
          const logged = loggedErrors(errors);
          expect(logged).toContain(failingOrgId);
          expect(logged).toContain("57P01");
          expect(logged).not.toContain("SECRET-CLOSE-MESSAGE");
        } finally {
          close.mockRestore();
          errors.mockRestore();
        }
      });

      it("une ligne dont l'âge vaut exactement le seuil est périmée : la liste la clôt INTERRUPTED (borne incluse)", async () => {
        const boundary = await signup(app, "exp-in03-boundary");
        const boundaryOrgId = await orgIdOf(boundary.userId);
        const service = await getService();
        const now = new Date();
        const row = await app.basePrisma.orgExport.create({
          data: {
            orgId: boundaryOrgId,
            kind: "RGPD",
            requestedBy: boundary.userId,
            status: "PENDING",
            createdAt: new Date(now.getTime() - staleAfterMs(service.timing)),
          },
        });

        const list = await service.list(boundaryOrgId, now);

        expect(list.rgpd.find((item) => item.id === row.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
      });
    });

    describe("W12-WR02 : la liste dit la même chose que les gardes", () => {
      const rowOf = (id: string) => app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } });

      it("un export RGPD et un export mensuel périmés, absents de la file, sont renvoyés FAILED INTERRUPTED et clos en base ; deletionExportReady reste vrai avec un export téléchargé plus ancien", async () => {
        const stale = await signup(app, "exp-w12-stale");
        const staleOrgId = await orgIdOf(stale.userId);
        const downloaded = await app.basePrisma.orgExport.create({
          data: {
            orgId: staleOrgId,
            kind: "RGPD",
            requestedBy: stale.userId,
            status: "DONE",
            createdAt: new Date(Date.now() - 2 * MS_PER_HOUR),
            expiresAt: new Date(Date.now() + MS_PER_DAY),
            downloadedAt: new Date(Date.now() - MS_PER_HOUR),
          },
        });
        const old = new Date(Date.now() - STALE_AGE_MS);
        const rgpd = await app.basePrisma.orgExport.create({
          data: { orgId: staleOrgId, kind: "RGPD", requestedBy: stale.userId, status: "RUNNING", createdAt: old, startedAt: old },
        });
        const monthly = await app.basePrisma.orgExport.create({
          data: { orgId: staleOrgId, kind: "INVOICES", period: "2020-01", status: "PENDING", createdAt: old },
        });

        const list = await listExports(stale.cookie);

        const listedRgpd = list.rgpd.find((item) => item.id === rgpd.id);
        expect(listedRgpd).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
        expect(listedRgpd?.finishedAt).not.toBeNull();
        expect(list.invoices.find((item) => item.id === monthly.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
        expect(list.rgpd.find((item) => item.id === downloaded.id)?.status).toBe("DONE");
        expect(list.deletionExportReady).toBe(true);
        expect(await rowOf(rgpd.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
        expect(await rowOf(monthly.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
        expect((await rowOf(downloaded.id)).status).toBe("DONE");
      });

      it("un orphelin RÉCENT (absent de la file, plus jeune que le seuil) reste en préparation jusqu'à sa péremption, puis la liste le clôt", async () => {
        const recent = await signup(app, "exp-w12-recent");
        const recentOrgId = await orgIdOf(recent.userId);
        const orphan = await app.basePrisma.orgExport.create({
          data: { orgId: recentOrgId, kind: "RGPD", requestedBy: recent.userId, status: "RUNNING", startedAt: new Date(Date.now() - 60_000) },
        });

        const first = await listExports(recent.cookie);

        expect(first.rgpd.find((item) => item.id === orphan.id)?.status).toBe("RUNNING");
        expect((await rowOf(orphan.id)).status).toBe("RUNNING");

        await app.basePrisma.orgExport.update({ where: { id: orphan.id }, data: { startedAt: new Date(Date.now() - STALE_AGE_MS) } });
        const second = await listExports(recent.cookie);

        expect(second.rgpd.find((item) => item.id === orphan.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
      });

      it("un PENDING encore dans la file de ce processus n'est jamais clos par la liste, même plus vieux que le seuil", async () => {
        const queued = await signup(app, "exp-w12-queued");
        const queuedOrgId = await orgIdOf(queued.userId);
        const release = holdRunner();
        try {
          const id = ((await (await post(queued.cookie)).json()) as OrgExportDto).id;
          await app.basePrisma.orgExport.update({ where: { id }, data: { createdAt: new Date(Date.now() - STALE_AGE_MS) } });

          const list = await listExports(queued.cookie);

          expect(list.rgpd.find((item) => item.id === id)?.status).toBe("PENDING");
          expect((await rowOf(id)).status).toBe("PENDING");
        } finally {
          release();
        }
        await waitForIdle(queuedOrgId);
      });
    });

    it("L4 : un export actif depuis le timeout mais avant la fin du délai de grâce de l'envoi bloque encore (pas de deux générations qui se chevauchent)", async () => {
      const overlap = await signup(app, "exp-l4");
      const overlapOrgId = await orgIdOf(overlap.userId);
      const service = await getService();
      const startedAt = new Date(Date.now() - service.timing.generationTimeoutMs - 1000);
      await app.basePrisma.orgExport.create({
        data: { orgId: overlapOrgId, kind: "RGPD", requestedBy: overlap.userId, status: "RUNNING", createdAt: startedAt, startedAt },
      });

      const res = await post(overlap.cookie);

      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("EXPORT_IN_PROGRESS");
    });

    it("W9-30 : un export actif depuis timeout + grâce + envoi d'email (dans la marge) bloque encore ; au-delà il est périmé", async () => {
      const mailPhase = await signup(app, "exp-w9-30");
      const mailPhaseOrgId = await orgIdOf(mailPhase.userId);
      const service = await getService();
      const { generationTimeoutMs, uploadSettleGraceMs, mailTimeoutMs } = service.timing as Timing & { mailTimeoutMs: number };
      const startedAt = new Date(Date.now() - (generationTimeoutMs + uploadSettleGraceMs + mailTimeoutMs + 1000));
      const running = await app.basePrisma.orgExport.create({
        data: { orgId: mailPhaseOrgId, kind: "RGPD", requestedBy: mailPhase.userId, status: "RUNNING", createdAt: startedAt, startedAt },
      });

      const blocked = await post(mailPhase.cookie);

      expect(blocked.status).toBe(409);
      expect(await errorCode(blocked)).toBe("EXPORT_IN_PROGRESS");
      await app.basePrisma.orgExport.update({ where: { id: running.id }, data: { startedAt: new Date(Date.now() - STALE_AGE_MS) } });
      expect((await post(mailPhase.cookie)).status).toBe(202);
    });

    it("A2 : un export clos pendant qu'il attend en file (autre instance, base) ne repasse pas RUNNING ni DONE quand la file l'atteint", async () => {
      const queued = await signup(app, "exp-a2-queued");
      const queuedOrgId = await orgIdOf(queued.userId);
      const release = holdRunner();
      let firstId: string;
      try {
        firstId = ((await (await post(queued.cookie)).json()) as OrgExportDto).id;
        await app.basePrisma.orgExport.update({
          where: { id: firstId },
          data: { status: "FAILED", errorCode: "INTERRUPTED", finishedAt: new Date() },
        });
      } finally {
        release();
      }
      await waitForIdle(queuedOrgId);

      const first = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: firstId } });
      expect(first.status).toBe("FAILED");
      expect(first.errorCode).toBe("INTERRUPTED");
      expect(first.objectKey).toBeNull();
    });

    it("A3 : un envoi bloqué fait passer l'export FAILED TIMED_OUT à l'échéance, sans objet partiel, et la file continue", async () => {
      const slow = await signup(app, "exp-a3-slow");
      const slowOrgId = await orgIdOf(slow.userId);
      await seedIncompressible(slowOrgId);
      const double = await getDouble();
      const service = await getService();
      const originalPut = double.putExportObject;
      const originalTiming = { ...service.timing };
      double.putExportObject = () => new Promise<void>(() => undefined);
      service.timing.generationTimeoutMs = SHORT_TIMEOUT_MS;
      service.timing.uploadSettleGraceMs = SHORT_GRACE_MS;
      let failedId: string;
      try {
        failedId = ((await (await post(slow.cookie)).json()) as OrgExportDto).id;

        const failed = await waitForDone(slow.cookie, failedId);

        expect(failed.status).toBe("FAILED");
        expect(failed.errorCode).toBe("TIMED_OUT");
        expect([...double.store.keys()].filter((key) => key.includes(failedId))).toEqual([]);
      } finally {
        double.putExportObject = originalPut;
        Object.assign(service.timing, originalTiming);
      }

      await createDoneExport(slow.cookie);
      expect(slowOrgId).toBeTruthy();
    });

    it("A4 : un téléchargement interrompu n'écrit pas downloadedAt ; un téléchargement complet l'écrit", async () => {
      const dl = await signup(app, "exp-a4");
      const id = await createDoneExport(dl.cookie);
      const double = await getDouble();
      const original = double.getExportStream;
      double.getExportStream = async () => {
        const stalled = new Readable({ read: () => undefined });
        stalled.push(Buffer.alloc(1024, 1));
        return stalled;
      };
      const controller = new AbortController();
      try {
        const res = await fetch(`${app.baseUrl}${EXPORTS}/${id}/download`, {
          headers: { cookie: dl.cookie },
          signal: controller.signal,
        });
        expect(res.status).toBe(200);
        const reader = (res.body as ReadableStream<Uint8Array>).getReader();
        await reader.read();
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, ABORT_SETTLE_MS));
      } finally {
        double.getExportStream = original;
      }

      const interrupted = await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } });
      expect(interrupted.downloadedAt).toBeNull();
      expect((await listExports(dl.cookie)).deletionExportReady).toBe(false);

      const complete = await download(dl.cookie, id);
      await complete.arrayBuffer();
      await waitForDownloaded(id);
    });

    it("M1 : une petite archive dont la fin de lecture arrive après la coupure du client n'écrit pas downloadedAt", async () => {
      const dl = await signup(app, "exp-m1");
      const id = await createDoneExport(dl.cookie);
      const double = await getDouble();
      const original = double.getExportStream;
      // 1 Kio (bien sous un tampon de flux) : la source se termine après que le client a coupé.
      double.getExportStream = async () => {
        const slowEnd = new Readable({ read: () => undefined });
        slowEnd.push(Buffer.alloc(1024, 1));
        setTimeout(() => slowEnd.push(null), SOURCE_END_DELAY_MS);
        return slowEnd;
      };
      const controller = new AbortController();
      try {
        const res = await fetch(`${app.baseUrl}${EXPORTS}/${id}/download`, {
          headers: { cookie: dl.cookie },
          signal: controller.signal,
        });
        expect(res.status).toBe(200);
        await (res.body as ReadableStream<Uint8Array>).getReader().read();
        controller.abort();
        await new Promise((resolve) => setTimeout(resolve, SOURCE_END_DELAY_MS + ABORT_SETTLE_MS));
      } finally {
        double.getExportStream = original;
      }

      expect((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } })).downloadedAt).toBeNull();
      expect((await listExports(dl.cookie)).deletionExportReady).toBe(false);
    });

    it("A5 : la transaction d'export borne statement_timeout et idle_in_transaction_session_timeout", async () => {
      const { db } = await import("@kessel/db");
      const {
        limitExportTransaction,
        EXPORT_STATEMENT_TIMEOUT_MS,
        EXPORT_IDLE_TRANSACTION_TIMEOUT_MS,
        GENERATION_TIMEOUT_MS,
      } = await import("./org-export.service");

      const settings = await db.transaction().execute(async (trx) => {
        await limitExportTransaction(trx);
        const { rows } = await sql<{ name: string; setting: string }>`
          SELECT name, setting FROM pg_settings
          WHERE name IN ('statement_timeout', 'idle_in_transaction_session_timeout')`.execute(trx);
        return Object.fromEntries(rows.map((row) => [row.name, Number(row.setting)]));
      });

      expect(settings).toEqual({
        statement_timeout: EXPORT_STATEMENT_TIMEOUT_MS,
        idle_in_transaction_session_timeout: EXPORT_IDLE_TRANSACTION_TIMEOUT_MS,
      });
      expect(EXPORT_STATEMENT_TIMEOUT_MS).toBeLessThan(GENERATION_TIMEOUT_MS);
      expect(EXPORT_IDLE_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(GENERATION_TIMEOUT_MS);
    });

    it("A5 : une table à colonnes JSON se pagine sans doublon ni perte avec des lots plus petits", async () => {
      const jsonOwner = await signup(app, "exp-a5-json");
      const jsonOrgId = await orgIdOf(jsonOwner.userId);
      const contact = await app.basePrisma.contact.create({ data: { orgId: jsonOrgId, name: "J", email: "j@example.com" } });
      const deal = await app.basePrisma.deal.create({ data: { orgId: jsonOrgId, contactId: contact.id, title: "D" } });
      const createdAt = new Date("2020-01-01T00:00:00.000Z");
      await app.basePrisma.proposal.createMany({
        data: Array.from({ length: JSON_ROWS }, (_, index) => ({
          id: `prop-${String(index).padStart(4, "0")}`,
          orgId: jsonOrgId,
          dealId: deal.id,
          title: `Proposition ${index}`,
          bodyJson: { index },
          createdAt,
        })),
      });

      const files = await requestArchive(jsonOwner.cookie);

      const ids = readJson<{ id: string }[]>(files, "proposals.json").map((row) => row.id);
      expect(ids).toHaveLength(JSON_ROWS);
      expect(ids).toEqual([...ids].sort());
    });

    it("A6 : une génération en échec détruit le flux avec une erreur (aucune fin propre, donc aucun ZIP tronqué envoyé) et journalise l'échec de retrait", async () => {
      const broken = await signup(app, "exp-a6");
      const brokenOrgId = await orgIdOf(broken.userId);
      const double = await getDouble();
      const service = await getService();
      const originalPut = double.putExportObject;
      const originalRemove = double.removeObjectKeys;
      let endedCleanly = false;
      let sawError = false;
      double.putExportObject = (_key, stream) =>
        new Promise<void>((resolve, reject) => {
          stream.on("data", () => undefined);
          stream.on("end", () => {
            endedCleanly = true;
            resolve();
          });
          stream.on("error", (error) => {
            sawError = true;
            reject(error);
          });
        });
      double.removeObjectKeys = async () => {
        throw Object.assign(new Error(`SECRET exports/${brokenOrgId}`), { code: "EREMOVE" });
      };
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const build = vi.spyOn(service, "buildDataEntries").mockImplementationOnce(async (_orgId: string, zip: ZipStream) => {
        await addJsonValueEntry(zip, "partial.json", { partial: true });
        throw new Error("génération interrompue");
      });
      try {
        const failedId = ((await (await post(broken.cookie)).json()) as OrgExportDto).id;
        const failed = await waitForDone(broken.cookie, failedId);
        await new Promise((resolve) => setTimeout(resolve, SHORT_GRACE_MS));

        expect(failed.status).toBe("FAILED");
        expect(endedCleanly).toBe(false);
        expect(sawError).toBe(true);
        const logged = loggedErrors(errors);
        expect(logged).toContain(`Export ${failedId} : retrait de l'objet partiel en échec (Error EREMOVE)`);
        expect(logged).not.toContain("SECRET");
        expect(logged).not.toContain("exports/");
      } finally {
        errors.mockRestore();
        build.mockRestore();
        double.putExportObject = originalPut;
        double.removeObjectKeys = originalRemove;
      }
    });
  });
});
