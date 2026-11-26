import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { Readable } from "node:stream";
import { strFromU8, unzipSync } from "fflate";
import {
  parisMonthRange,
  previousParisMonth,
  quotaPeriod,
  type MonthlyExportSettingsDto,
  type OrgExportDto,
  type OrgExportListDto,
} from "@kessel/shared";
import type { MailMessage } from "../mail/mailer.port";
import { bootTestApp } from "../test-app";
import type { ExportRunner } from "./export-runner";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { addMember, setActive, signUpVerified, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e export mensuel des factures (RGPD-04, D-20, D-21) : activation, relance d'un mois passé, archive jointe à
// l'email. Postgres réel, Chromium réel, stockage en mémoire. Un seul boot (`smtp: true` est figé par fichier) ;
// une org par scénario : l'unicité (org, INVOICES, période) et `fakeMailer.sent` sont partagés par le boot.

const BOOT_TIMEOUT_MS = 180_000;
const TEST_TIMEOUT_MS = 120_000;
const EXPORTS = "/api/orgs/me/exports";
const SETTINGS = "/api/orgs/me/invoice-export";
const RERUN = "/api/orgs/me/invoice-exports";
const POLL_INTERVAL_MS = 100;
const POLL_TIMEOUT_MS = 60_000;
const MS_PER_DAY = 86_400_000;
const MONTHLY_MAIL = "invoices-monthly";
const INVOICE_LOCK_KEY = "invoice-exports";
// Plafond du runner abaissé pour le scénario d'une génération qui ne rend jamais la main, et marge d'attente
// du passage : le plafond doit suffire, sans que le test n'attende le seuil de production (~17 min).
const SHORT_RUNNER_CAP_MS = 400;
const PROCESS_DUE_DEADLINE_MS = 8_000;
// 2026-12-01 05:00 à Paris : le passage quotidien traite alors novembre 2026.
const DECEMBER_FIRST = new Date("2026-12-01T05:00:00+01:00");
const NOVEMBER = "2026-11";
// 2026-10-31T23:30:00Z = 2026-11-01 00:30 à Paris : novembre, pas octobre.
const NOVEMBER_BOUNDARY_UTC = "2026-10-31T23:30:00Z";
const OCTOBER_UTC = "2026-10-15T12:00:00Z";

interface MonthlyJob {
  run(): Promise<void>;
  onApplicationBootstrap(): void;
  onModuleDestroy(): Promise<void>;
}
interface RecoveryJob {
  recoverInterrupted(now?: Date): Promise<number>;
}
interface MonthlyService {
  processDue(now: Date): Promise<number>;
  run(exportId: string): Promise<void>;
  limits: { maxAttachmentBytes: number };
}
// Doublon mémoire du stockage (test-app.ts) : `store` expose les objets, les méthodes sont espionnées.
interface StorageDouble {
  store: Map<string, Buffer>;
  statObjectSize(key: string): Promise<number>;
  putExportObject(key: string, stream: NodeJS.ReadableStream): Promise<void>;
  getExportStream(key: string): Promise<NodeJS.ReadableStream>;
}

interface Scenario {
  owner: SignedUp;
  orgId: string;
  clientId: string;
}
interface IssuedInvoice {
  id: string;
  number: string;
}
type Archive = Record<string, Uint8Array>;

const QUEUE_SETTLE_MS = 200;
const waitUntil = async (isDone: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await isDone())) {
    if (Date.now() > deadline) throw new Error("condition non atteinte");
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
};

const frenchMonth = (period: string): string =>
  new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(`${period}-15T12:00:00Z`),
  );

describe("e2e export mensuel des factures (RGPD-04 — real PG + Chromium, SMTP configuré)", () => {
  let app: TestApp;
  let service: MonthlyService;
  let job: MonthlyJob;
  let runner: ExportRunner;
  let maintenance: RecoveryJob;
  let staleAfterMs = 0;
  const previousMonth = previousParisMonth(new Date());
  // Milieu du mois précédent de Paris, en UTC : sans ambiguïté de frontière.
  const midPreviousMonth = new Date(parisMonthRange(previousMonth).start.getTime() + 14 * MS_PER_DAY).toISOString();

  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const newScenario = async (label: string): Promise<Scenario> => {
    const owner = await signUpVerified(app, label);
    const orgId = await orgIdOf(owner.userId);
    await seedIssuableIdentity(app, orgId);
    return { owner, orgId, clientId: await createIssuableClient(app, orgId) };
  };
  // Émet par l'API (PDF réel) puis place `issuedAt` en SQL, en chaîne littérale UTC (colonne `timestamp` sans fuseau).
  const issueInvoice = async (scenario: Scenario, issuedAtUtc?: string): Promise<IssuedInvoice> => {
    const headers = { "content-type": "application/json", cookie: scenario.owner.cookie };
    const created = await fetch(`${app.baseUrl}/api/invoices`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        clientOrgId: scenario.clientId,
        dueDate: "2035-01-01T00:00:00.000Z",
        freeLines: [
          { sourceType: "FREE", description: "Prestation", quantity: "2", unitPrice: "50", vatRate: 0.2, position: 0 },
        ],
      }),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const issued = await fetch(`${app.baseUrl}/api/invoices/${id}/issue`, { method: "POST", headers });
    expect(issued.status).toBe(201);
    const { invoiceNumber } = (await issued.json()) as { invoiceNumber: string };
    if (issuedAtUtc) {
      await app.basePrisma.$executeRaw`UPDATE "Invoice" SET "issuedAt" = ${issuedAtUtc}::timestamp WHERE "id" = ${id}`;
    }
    return { id, number: invoiceNumber };
  };
  const monthlyMails = (scenario: Scenario): MailMessage[] =>
    app.fakeMailer.sent.filter((mail) => mail.meta.kind === MONTHLY_MAIL && mail.to === scenario.owner.email);
  const patchSettings = (cookie: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${SETTINGS}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const postRerun = (cookie: string, body: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${RERUN}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const waitForInvoiceExport = async (cookie: string, exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie } });
      const found = ((await res.json()) as OrgExportListDto).invoices.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };
  // Une seule org active : processDue parcourt toutes les orgs à export activé du boot partagé.
  const onlyEnabled = async (...orgIds: string[]): Promise<void> => {
    await app.basePrisma.organization.updateMany({ data: { invoiceExportEnabled: false } });
    await app.basePrisma.organization.updateMany({ where: { id: { in: orgIds } }, data: { invoiceExportEnabled: true } });
  };
  const exportRows = (orgId: string) => app.basePrisma.orgExport.findMany({ where: { orgId, kind: "INVOICES" } });
  const archiveOf = (mail: MailMessage): Archive => {
    const [attachment] = mail.attachments ?? [];
    expect(attachment).toBeDefined();
    return unzipSync(new Uint8Array(attachment.content));
  };

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
    const { InvoiceExportService } = await import("./invoice-export.service");
    const { InvoiceExportJob } = await import("./invoice-export.job");
    service = app._nestApp.get(InvoiceExportService);
    job = app._nestApp.get(InvoiceExportJob);
    const { ExportRunner: RunnerToken } = await import("./export-runner");
    const { ExportMaintenanceJob } = await import("./export-maintenance.job");
    ({ EXPORT_STALE_AFTER_MS: staleAfterMs } = await import("./org-export.service"));
    runner = app._nestApp.get(RunnerToken);
    maintenance = app._nestApp.get(ExportMaintenanceJob);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  describe("tracer : relance d'un mois passé jusqu'à l'email avec l'archive jointe", () => {
    it(
      "active l'export mensuel puis relance le mois précédent : email invoices-monthly avec le ZIP des factures du mois",
      async () => {
        const scenario = await newScenario("inv-tracer");
        const inPreviousMonth = await issueInvoice(scenario, midPreviousMonth);
        const inCurrentMonth = await issueInvoice(scenario);

        const enabled = await patchSettings(scenario.owner.cookie, { enabled: true });
        expect(enabled.status).toBe(200);
        expect(((await enabled.json()) as MonthlyExportSettingsDto).enabled).toBe(true);

        const rerun = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(rerun.status).toBe(202);
        const created = (await rerun.json()) as OrgExportDto;
        expect(created.kind).toBe("INVOICES");
        expect(created.period).toBe(previousMonth);

        const done = await waitForInvoiceExport(scenario.owner.cookie, created.id);
        expect(done.status).toBe("DONE");
        expect(done.delivery).toBe("ATTACHMENT");
        expect(done.expiresAt).not.toBeNull();

        const [mail] = monthlyMails(scenario);
        expect(monthlyMails(scenario)).toHaveLength(1);
        expect(mail.subject).toBe(`Vos factures de ${frenchMonth(previousMonth)}`);
        expect(mail.attachments).toHaveLength(1);
        expect(mail.attachments?.[0]).toMatchObject({
          filename: `kessel-factures-${previousMonth}.zip`,
          contentType: "application/zip",
        });
        const files = archiveOf(mail);
        expect(Object.keys(files)).toContain(`factures/${inPreviousMonth.number}.pdf`);
        expect(Object.keys(files)).not.toContain(`factures/${inCurrentMonth.number}.pdf`);
        expect(Object.keys(files)).toContain("manifest.json");
        expect(strFromU8(files["manifest.json"])).toContain(previousMonth);
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("passage quotidien, rattrapage et unicité", () => {
    it(
      "crée l'export du mois précédent de Paris une seule fois, avec la facture émise à la frontière du mois",
      async () => {
        const scenario = await newScenario("inv-due");
        const boundary = await issueInvoice(scenario, NOVEMBER_BOUNDARY_UTC);
        const october = await issueInvoice(scenario, OCTOBER_UTC);
        await onlyEnabled(scenario.orgId);

        expect(await service.processDue(DECEMBER_FIRST)).toBe(1);

        const rows = await exportRows(scenario.orgId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ period: NOVEMBER, status: "DONE", delivery: "ATTACHMENT" });
        expect(monthlyMails(scenario)).toHaveLength(1);
        const files = archiveOf(monthlyMails(scenario)[0]);
        expect(Object.keys(files)).toContain(`factures/${boundary.number}.pdf`);
        expect(Object.keys(files)).not.toContain(`factures/${october.number}.pdf`);

        expect(await service.processDue(DECEMBER_FIRST)).toBe(0);
        expect(await exportRows(scenario.orgId)).toHaveLength(1);
        expect(monthlyMails(scenario)).toHaveLength(1);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "I18N-01 : l'email mensuel suit la langue de l'org (en) : objet et mois en anglais",
      async () => {
        const scenario = await newScenario("inv-en");
        await issueInvoice(scenario, NOVEMBER_BOUNDARY_UTC);
        await onlyEnabled(scenario.orgId);
        await app.basePrisma.organization.update({ where: { id: scenario.orgId }, data: { defaultLocale: "en" } });

        expect(await service.processDue(DECEMBER_FIRST)).toBe(1);

        const [mail] = monthlyMails(scenario);
        expect(monthlyMails(scenario)).toHaveLength(1);
        expect(mail.subject).toBe("Your invoices for November 2026");
        expect(mail.text).toContain("Keep this archive");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "deux passages simultanés donnent une seule ligne et un seul email",
      async () => {
        const scenario = await newScenario("inv-parallel");
        await issueInvoice(scenario, NOVEMBER_BOUNDARY_UTC);
        await onlyEnabled(scenario.orgId);

        const created = await Promise.all([service.processDue(DECEMBER_FIRST), service.processDue(DECEMBER_FIRST)]);

        expect(created.reduce((total, count) => total + count, 0)).toBe(1);
        expect(await exportRows(scenario.orgId)).toHaveLength(1);
        expect(monthlyMails(scenario)).toHaveLength(1);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "W10-41 : un PENDING encore en file n'est ni récupéré ni jugé périmé : le rattrapage de plusieurs orgs envoie tout",
      async () => {
        const scenarios = [await newScenario("inv-q1"), await newScenario("inv-q2"), await newScenario("inv-q3")];
        for (const scenario of scenarios) await issueInvoice(scenario, NOVEMBER_BOUNDARY_UTC);
        const orgIds = scenarios.map((scenario) => scenario.orgId);
        await onlyEnabled(...orgIds);
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        // La file est en série : les trois lignes PENDING attendent derrière cette tâche.
        runner.enqueue({ id: "test-gate", run: () => gate });
        const catchUp = service.processDue(DECEMBER_FIRST);
        const where = { orgId: { in: orgIds }, kind: "INVOICES" as const };
        await waitUntil(async () => (await app.basePrisma.orgExport.count({ where: { ...where, status: "PENDING" } })) === 3);
        await new Promise((resolve) => setTimeout(resolve, QUEUE_SETTLE_MS));
        // L'attente en file a dépassé le seuil de péremption.
        const waited = new Date(Date.now() - 2 * staleAfterMs);
        await app.basePrisma.orgExport.updateMany({ where, data: { createdAt: waited } });

        await maintenance.recoverInterrupted();
        release();

        expect(await catchUp).toBe(3);
        for (const scenario of scenarios) {
          const rows = await exportRows(scenario.orgId);
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject({ status: "DONE", errorCode: null });
          expect(monthlyMails(scenario)).toHaveLength(1);
        }
      },
      TEST_TIMEOUT_MS,
    );

    it("W10-41 : la relance manuelle ne reprend pas un PENDING encore en file, même plus vieux que le seuil", async () => {
      const scenario = await newScenario("inv-q-rerun");
      await issueInvoice(scenario, midPreviousMonth);
      const queued = await app.basePrisma.orgExport.create({
        data: {
          orgId: scenario.orgId,
          kind: "INVOICES",
          period: previousMonth,
          status: "PENDING",
          createdAt: new Date(Date.now() - 2 * staleAfterMs),
        },
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      runner.enqueue({ id: queued.id, run: () => gate });
      try {
        const res = await postRerun(scenario.owner.cookie, { period: previousMonth });

        expect(res.status).toBe(409);
        expect((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: queued.id } })).status).toBe("PENDING");
      } finally {
        release();
      }
    });

    it("ne traite pas une org dont l'export mensuel est désactivé", async () => {
      const scenario = await newScenario("inv-disabled");
      await onlyEnabled();

      expect(await service.processDue(DECEMBER_FIRST)).toBe(0);

      expect(await exportRows(scenario.orgId)).toHaveLength(0);
      expect(monthlyMails(scenario)).toHaveLength(0);
    });

    it("sans SMTP : activation 409 SMTP_NOT_CONFIGURED, désactivation 200, processDue et relance ne créent rien", async () => {
      const scenario = await newScenario("inv-nosmtp");
      const host = process.env.SMTP_HOST;
      delete process.env.SMTP_HOST;
      try {
        const enable = await patchSettings(scenario.owner.cookie, { enabled: true });
        expect(enable.status).toBe(409);
        expect(((await enable.json()) as { code: string }).code).toBe("SMTP_NOT_CONFIGURED");

        const disable = await patchSettings(scenario.owner.cookie, { enabled: false });
        expect(disable.status).toBe(200);
        expect(((await disable.json()) as MonthlyExportSettingsDto).enabled).toBe(false);

        await onlyEnabled(scenario.orgId);
        expect(await service.processDue(DECEMBER_FIRST)).toBe(0);
        const rerun = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(rerun.status).toBe(409);
        expect(((await rerun.json()) as { code: string }).code).toBe("SMTP_NOT_CONFIGURED");
        expect(await exportRows(scenario.orgId)).toHaveLength(0);
      } finally {
        if (host !== undefined) process.env.SMTP_HOST = host;
      }
    });

    it(
      "le job tourne sous le verrou consultatif invoice-exports et est planifié à 05:00 Europe/Paris",
      async () => {
        const scenario = await newScenario("inv-lock");
        await onlyEnabled(scenario.orgId);
        const { SchedulerRegistry } = await import("@nestjs/schedule");
        const cron = (app._nestApp.get(SchedulerRegistry) as InstanceType<typeof SchedulerRegistry>).getCronJob(
          INVOICE_LOCK_KEY,
        );
        expect(cron.cronTime.source).toBe("0 5 * * *");
        expect(cron.cronTime.timeZone).toBe("Europe/Paris");

        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
        await holder.connect();
        try {
          await holder.query("SELECT pg_advisory_lock(hashtext($1))", [INVOICE_LOCK_KEY]);
          await job.run();
          expect(await exportRows(scenario.orgId)).toHaveLength(0);
          await holder.query("SELECT pg_advisory_unlock(hashtext($1))", [INVOICE_LOCK_KEY]);
        } finally {
          await holder.end();
        }

        await job.run();

        const rows = await exportRows(scenario.orgId);
        expect(rows).toHaveLength(1);
        expect(rows[0].period).toBe(previousMonth);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "W12-WR03 : une génération qui ne rend jamais la main n'empêche pas processDue de rendre la main au plafond du runner, ni le verrou d'être libéré",
      async () => {
        const scenario = await newScenario("inv-hung-cap");
        await onlyEnabled(scenario.orgId);
        const hung = vi.spyOn(service, "run").mockImplementation(() => new Promise<void>(() => undefined));
        const defaultCap = runner.limits.hardCapMs;
        runner.limits.hardCapMs = SHORT_RUNNER_CAP_MS;
        const probe = new pg.Client({ connectionString: process.env.DATABASE_URL });
        let timer: NodeJS.Timeout | undefined;
        try {
          const outcome = await Promise.race([
            job.run().then(() => "returned" as const),
            new Promise<"hung">((resolve) => {
              timer = setTimeout(() => resolve("hung"), PROCESS_DUE_DEADLINE_MS);
            }),
          ]);

          expect(outcome).toBe("returned");
          expect(runner.inFlightIds()).toEqual([]);
          await probe.connect();
          const { rows } = await probe.query<{ got: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS got", [
            INVOICE_LOCK_KEY,
          ]);
          expect(rows[0].got).toBe(true);
          await probe.query("SELECT pg_advisory_unlock(hashtext($1))", [INVOICE_LOCK_KEY]);
        } finally {
          clearTimeout(timer);
          runner.limits.hardCapMs = defaultCap;
          hung.mockRestore();
          await probe.end().catch(() => undefined);
          await app.basePrisma.orgExport.updateMany({
            where: { orgId: scenario.orgId, status: "PENDING" },
            data: { status: "FAILED", errorCode: "INTERRUPTED" },
          });
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "le rattrapage au démarrage traite le mois précédent sans bloquer le démarrage",
      async () => {
        const scenario = await newScenario("inv-catchup");
        await onlyEnabled(scenario.orgId);

        job.onApplicationBootstrap();
        await job.onModuleDestroy();

        const rows = await exportRows(scenario.orgId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ period: previousMonth, status: "DONE" });
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("accès et période de relance", () => {
    let scenario: Scenario;
    let member: SignedUp;

    beforeAll(async () => {
      scenario = await newScenario("inv-access");
      member = await signUpVerified(app, "inv-member");
      await addMember(app, scenario.owner.cookie, scenario.orgId, member.userId, "member");
      await setActive(app, member.cookie, scenario.orgId);
    }, BOOT_TIMEOUT_MS);

    it("refuse un membre sur l'activation et sur la relance (403)", async () => {
      expect((await patchSettings(member.cookie, { enabled: true })).status).toBe(403);
      expect((await postRerun(member.cookie, { period: previousMonth })).status).toBe(403);
      expect(await exportRows(scenario.orgId)).toHaveLength(0);
    });

    it("refuse une période mal formée, courante, future ou trop ancienne : 400 PERIOD_INVALID", async () => {
      const tooOld = previousParisMonth(new Date(Date.now() - 400 * MS_PER_DAY));
      for (const period of ["2026-13", "2026-1", "novembre", quotaPeriod(new Date()), "2099-01", tooOld, ""]) {
        const res = await postRerun(scenario.owner.cookie, { period });
        expect(res.status, `période « ${period} »`).toBe(400);
        expect(((await res.json()) as { code: string }).code).toBe("PERIOD_INVALID");
      }
      const missing = await postRerun(scenario.owner.cookie, {});
      expect(missing.status).toBe(400);
      expect(((await missing.json()) as { code: string }).code).toBe("PERIOD_INVALID");
      expect(await exportRows(scenario.orgId)).toHaveLength(0);
    });

    it(
      "répond 409 EXPORT_IN_PROGRESS pour une période déjà en cours, et réécrit une ligne morte ou terminée",
      async () => {
        const running = await app.basePrisma.orgExport.create({
          data: { orgId: scenario.orgId, kind: "INVOICES", period: previousMonth, status: "RUNNING", startedAt: new Date() },
        });
        const blocked = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(blocked.status).toBe(409);
        expect(((await blocked.json()) as { code: string }).code).toBe("EXPORT_IN_PROGRESS");

        // Vieille de plus que le délai global : considérée comme morte, la relance la réécrit.
        await app.basePrisma.orgExport.update({
          where: { id: running.id },
          data: { startedAt: new Date(Date.now() - 20 * 60_000), errorCode: "STALE" },
        });
        const rerun = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(rerun.status).toBe(202);
        const created = (await rerun.json()) as OrgExportDto;
        expect(created.id).toBe(running.id);
        expect(created.errorCode).toBeNull();
        expect((await waitForInvoiceExport(scenario.owner.cookie, created.id)).status).toBe("DONE");
        expect(await exportRows(scenario.orgId)).toHaveLength(1);

        const again = await postRerun(scenario.owner.cookie, { period: previousMonth });
        expect(again.status).toBe(202);
        expect(((await again.json()) as OrgExportDto).id).toBe(running.id);
        await waitForInvoiceExport(scenario.owner.cookie, running.id);
      },
      TEST_TIMEOUT_MS,
    );
  });

  describe("seuil de pièce jointe, mois vide et échecs", () => {
    const FIXED_SIZE_BYTES = 1000;
    const SHORT_TIMEOUT_MS = 200;
    let storage: StorageDouble;
    let timing: { generationTimeoutMs: number; uploadSettleGraceMs: number; mailTimeoutMs: number };
    let defaultMaxAttachmentBytes = 0;

    beforeAll(async () => {
      // Import dynamique : @kessel/db lit DATABASE_URL à l'import, posée par bootTestApp.
      defaultMaxAttachmentBytes = (await import("../invoices/invoice-email.service")).MAX_ATTACHMENT_BYTES;
      const { StorageService } = await import("@kessel/proposals");
      const { OrgExportService } = await import("./org-export.service");
      storage = app._nestApp.get(StorageService);
      timing = (app._nestApp.get(OrgExportService) as { timing: typeof timing }).timing;
    });

    const runMonth = async (scenario: Scenario, period = previousMonth): Promise<OrgExportDto> => {
      const res = await postRerun(scenario.owner.cookie, { period });
      expect(res.status).toBe(202);
      return waitForInvoiceExport(scenario.owner.cookie, ((await res.json()) as OrgExportDto).id);
    };
    const objectKeyOf = (scenario: Scenario, exportId: string): string => `exports/${scenario.orgId}/${exportId}.zip`;

    it(
      "W9-30 : une relance ne réécrit pas une ligne RUNNING dont l'envoi d'email est encore dans la marge de péremption",
      async () => {
        const scenario = await newScenario("inv-w9-30");
        const startedAt = new Date(
          Date.now() - (timing.generationTimeoutMs + timing.uploadSettleGraceMs + timing.mailTimeoutMs + 1000),
        );
        const mailing = await app.basePrisma.orgExport.create({
          data: { orgId: scenario.orgId, kind: "INVOICES", period: previousMonth, status: "RUNNING", createdAt: startedAt, startedAt },
        });

        const blocked = await postRerun(scenario.owner.cookie, { period: previousMonth });

        expect(blocked.status).toBe(409);
        expect(((await blocked.json()) as { code: string }).code).toBe("EXPORT_IN_PROGRESS");
        expect((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: mailing.id } })).startedAt?.getTime()).toBe(
          startedAt.getTime(),
        );
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "joint l'archive à la taille exacte du seuil, et bascule sur un lien avec l'archive téléchargeable un octet au-dessus",
      async () => {
        const scenario = await newScenario("inv-threshold");
        const invoice = await issueInvoice(scenario, midPreviousMonth);
        const sizeSpy = vi.spyOn(storage, "statObjectSize").mockResolvedValue(FIXED_SIZE_BYTES);
        // La lecture de la pièce jointe est plafonnée au seuil (W9-31) : la taille annoncée étant figée à 1000, le
        // contenu lu fait aussi 1000 octets pour que seule la comparaison au seuil soit en jeu.
        const readSpy = vi
          .spyOn(storage, "getExportStream")
          .mockImplementation(async () => Readable.from([Buffer.alloc(FIXED_SIZE_BYTES)]));
        try {
          service.limits.maxAttachmentBytes = FIXED_SIZE_BYTES;
          const attached = await runMonth(scenario);
          expect(attached).toMatchObject({ status: "DONE", delivery: "ATTACHMENT", sizeBytes: FIXED_SIZE_BYTES });
          expect(monthlyMails(scenario)).toHaveLength(1);
          expect(monthlyMails(scenario)[0].attachments).toHaveLength(1);

          service.limits.maxAttachmentBytes = FIXED_SIZE_BYTES - 1;
          const linked = await runMonth(scenario);
          expect(linked).toMatchObject({ status: "DONE", delivery: "LINK" });
          const [, linkMail] = monthlyMails(scenario);
          expect(monthlyMails(scenario)).toHaveLength(2);
          expect(linkMail.attachments ?? []).toHaveLength(0);
          expect(linkMail.text).toContain("/settings/data");
          const expiry = new Intl.DateTimeFormat("fr-FR", {
            timeZone: "Europe/Paris",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
          }).format(new Date(linked.expiresAt as string));
          expect(linkMail.text).toContain(expiry);
          expect(linkMail.text).toContain("Kessel n'est pas votre archive légale.");

          // Le lien mène à une archive téléchargeable par la route authentifiée existante.
          sizeSpy.mockRestore();
          readSpy.mockRestore();
          const download = await fetch(`${app.baseUrl}${EXPORTS}/${linked.id}/download`, {
            headers: { cookie: scenario.owner.cookie },
          });
          expect(download.status).toBe(200);
          const files = unzipSync(new Uint8Array(await download.arrayBuffer()));
          expect(Object.keys(files)).toContain(`factures/${invoice.number}.pdf`);
        } finally {
          service.limits.maxAttachmentBytes = defaultMaxAttachmentBytes;
          sizeSpy.mockRestore();
          readSpy.mockRestore();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "envoie quand même l'email d'un mois sans facture, avec une archive qui ne contient que manifest.json",
      async () => {
        const scenario = await newScenario("inv-empty");
        await issueInvoice(scenario);

        const done = await runMonth(scenario);

        expect(done.status).toBe("DONE");
        expect(monthlyMails(scenario)).toHaveLength(1);
        const files = archiveOf(monthlyMails(scenario)[0]);
        expect(Object.keys(files)).toEqual(["manifest.json"]);
        expect(JSON.parse(strFromU8(files["manifest.json"]))).toMatchObject({
          period: previousMonth,
          documentCount: 0,
          files: ["manifest.json"],
        });
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "passe FAILED MAIL_FAILED sans email ni archive conservée quand l'envoi échoue, puis la relance du même mois réussit",
      async () => {
        const scenario = await newScenario("inv-mailfail");
        await issueInvoice(scenario, midPreviousMonth);
        app.fakeMailer.failNext = true;

        const failed = await runMonth(scenario);

        expect(failed).toMatchObject({ status: "FAILED", errorCode: "MAIL_FAILED", delivery: null });
        expect(monthlyMails(scenario)).toHaveLength(0);
        expect(storage.store.has(objectKeyOf(scenario, failed.id))).toBe(false);
        expect((await app.basePrisma.orgExport.findUniqueOrThrow({ where: { id: failed.id } })).objectKey).toBeNull();

        const retried = await runMonth(scenario);

        expect(retried).toMatchObject({ id: failed.id, status: "DONE", errorCode: null });
        expect(monthlyMails(scenario)).toHaveLength(1);
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "passe FAILED MAIL_FAILED quand le serveur d'email ne rend jamais la main, sans geler la file",
      async () => {
        const scenario = await newScenario("inv-mailhang");
        await issueInvoice(scenario, midPreviousMonth);
        const previous = timing.mailTimeoutMs;
        timing.mailTimeoutMs = SHORT_TIMEOUT_MS;
        const sendSpy = vi.spyOn(app.fakeMailer, "send").mockImplementation(() => new Promise<void>(() => undefined));
        try {
          const failed = await runMonth(scenario);

          expect(failed).toMatchObject({ status: "FAILED", errorCode: "MAIL_FAILED" });
          expect(storage.store.has(objectKeyOf(scenario, failed.id))).toBe(false);
        } finally {
          sendSpy.mockRestore();
          timing.mailTimeoutMs = previous;
        }
        expect((await runMonth(scenario)).status).toBe("DONE");
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "W9-31 : une archive plus grosse que le seuil malgré une taille annoncée sous le seuil n'est pas lue en entier : FAILED MAIL_FAILED, aucun email",
      async () => {
        const scenario = await newScenario("inv-w9-31");
        await issueInvoice(scenario, midPreviousMonth);
        const sizeSpy = vi.spyOn(storage, "statObjectSize").mockResolvedValue(1);
        try {
          service.limits.maxAttachmentBytes = 100;

          const failed = await runMonth(scenario);

          expect(failed).toMatchObject({ status: "FAILED", errorCode: "MAIL_FAILED", delivery: null });
          expect(monthlyMails(scenario)).toHaveLength(0);
          expect(storage.store.has(objectKeyOf(scenario, failed.id))).toBe(false);
        } finally {
          service.limits.maxAttachmentBytes = defaultMaxAttachmentBytes;
          sizeSpy.mockRestore();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "n'envoie ni pièce jointe ni lien quand la génération échoue",
      async () => {
        const scenario = await newScenario("inv-genfail");
        await issueInvoice(scenario, midPreviousMonth);
        const putSpy = vi.spyOn(storage, "putExportObject").mockRejectedValue(new Error("secret object key exports/x"));
        try {
          const failed = await runMonth(scenario);

          expect(failed).toMatchObject({ status: "FAILED", errorCode: "GENERATION_FAILED" });
          expect(monthlyMails(scenario)).toHaveLength(0);
          expect(storage.store.has(objectKeyOf(scenario, failed.id))).toBe(false);
        } finally {
          putSpy.mockRestore();
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "n'envoie ni pièce jointe ni lien quand la génération dépasse le délai global : FAILED TIMED_OUT",
      async () => {
        const scenario = await newScenario("inv-timeout");
        await issueInvoice(scenario, midPreviousMonth);
        const previous = { ...timing };
        timing.generationTimeoutMs = SHORT_TIMEOUT_MS;
        timing.uploadSettleGraceMs = SHORT_TIMEOUT_MS;
        const putSpy = vi.spyOn(storage, "putExportObject").mockImplementation(() => new Promise<void>(() => undefined));
        try {
          const failed = await runMonth(scenario);

          expect(failed).toMatchObject({ status: "FAILED", errorCode: "TIMED_OUT" });
          expect(monthlyMails(scenario)).toHaveLength(0);
          expect(storage.store.has(objectKeyOf(scenario, failed.id))).toBe(false);
        } finally {
          putSpy.mockRestore();
          Object.assign(timing, previous);
        }
      },
      TEST_TIMEOUT_MS,
    );
  });
});
