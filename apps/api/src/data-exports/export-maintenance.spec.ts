import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Logger } from "@nestjs/common";
import pg from "pg";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { ExportRunner } from "./export-runner";
import { signUpVerified, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";

// e2e maintenance et fin d'export RGPD (RGPD-01, D-19) : email de mise à disposition, récupération au démarrage,
// nettoyage quotidien. Postgres réel, stockage en mémoire. `smtp: true` est figé par fichier : un seul boot ici.

const BOOT_TIMEOUT_MS = 180_000;
const EXPORTS = "/api/orgs/me/exports";
const POLL_INTERVAL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;
const MS_PER_DAY = 86_400_000;
const CLEANUP_LOCK_KEY = "org-exports-cleanup";
const SHORT_MAIL_TIMEOUT_MS = 200;
// Plus vieux que toute péremption (15 min + 5 s + 30 s + marge) : un export de ce âge est un orphelin.
const STALE_AGE_MS = 20 * 60_000;
const staleDate = (): Date => new Date(Date.now() - STALE_AGE_MS);

interface MaintenanceJob {
  recoverInterrupted(now?: Date): Promise<number>;
  cleanupExpired(now: Date): Promise<number>;
  cleanupDaily(): Promise<void>;
  onApplicationBootstrap(): Promise<void>;
}
interface StorageDouble {
  store: Map<string, Buffer>;
  removeObjectKeys(bucket: "signed" | "portal", keys: string[]): Promise<void>;
}
interface TimingHolder {
  timing: { mailTimeoutMs: number };
}

describe("e2e maintenance des exports RGPD (RGPD-01 — real PG, SMTP configuré)", () => {
  let app: TestApp;
  let owner: SignedUp;
  let orgId: string;
  let storage: StorageDouble;
  let job: MaintenanceJob;
  let runner: ExportRunner;
  let timingHolder: TimingHolder;
  let schedulerRegistry: {
    getCronJob(name: string): { cronTime: { source: string | Date; timeZone?: string } };
  };

  const orgIdOf = async (userId: string): Promise<string> => {
    const rows = await app.basePrisma.$queryRaw<{ organizationId: string }[]>`
      SELECT "organizationId" FROM "member" WHERE "userId" = ${userId} LIMIT 1`;
    return rows[0].organizationId;
  };
  const readyMails = () => app.fakeMailer.sent.filter((mail) => mail.meta.kind === "org-export-ready");
  // La file d'export est en série : quand cette tâche s'exécute, la précédente (envoi de l'email compris) est finie.
  const queueIdle = (): Promise<void> =>
    new Promise((resolve) => runner.enqueue({ id: "test-barrier", run: async () => resolve() }));
  const waitForExport = async (exportId: string): Promise<OrgExportDto> => {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const res = await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie: owner.cookie } });
      const found = ((await res.json()) as OrgExportListDto).rgpd.find((item) => item.id === exportId);
      if (found && (found.status === "DONE" || found.status === "FAILED")) return found;
      if (Date.now() > deadline) throw new Error(`export ${exportId} non terminé`);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };
  const requestExport = async (): Promise<OrgExportDto> => {
    const res = await fetch(`${app.baseUrl}${EXPORTS}`, { method: "POST", headers: { cookie: owner.cookie } });
    expect(res.status).toBe(202);
    const created = (await res.json()) as OrgExportDto;
    return waitForExport(created.id);
  };
  const insertExport = (
    status: "PENDING" | "RUNNING" | "DONE",
    extra: {
      objectKey?: string;
      expiresAt?: Date;
      kind?: "RGPD" | "INVOICES";
      period?: string;
      createdAt?: Date;
      startedAt?: Date;
    } = {},
  ): Promise<{ id: string }> =>
    app.basePrisma.orgExport.create({
      data: {
        orgId,
        kind: extra.kind ?? "RGPD",
        status,
        period: extra.period,
        objectKey: extra.objectKey,
        expiresAt: extra.expiresAt,
        createdAt: extra.createdAt,
        startedAt: extra.startedAt,
      },
    });
  const row = (id: string) => app.basePrisma.orgExport.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    app = await bootTestApp({ smtp: true });
    const { StorageService } = await import("@kessel/proposals");
    const { ExportMaintenanceJob } = await import("./export-maintenance.job");
    const { OrgExportService } = await import("./org-export.service");
    const { SchedulerRegistry } = await import("@nestjs/schedule");
    storage = app._nestApp.get(StorageService);
    job = app._nestApp.get(ExportMaintenanceJob);
    runner = app._nestApp.get(ExportRunner);
    timingHolder = app._nestApp.get(OrgExportService);
    schedulerRegistry = app._nestApp.get(SchedulerRegistry);
    owner = await signUpVerified(app, "maint-owner");
    orgId = await orgIdOf(owner.userId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  describe("email de fin d'export", () => {
    it("envoie au demandeur « Votre export de données est prêt » avec l'expiration et un lien vers /settings/data", async () => {
      const done = await requestExport();
      expect(done.status).toBe("DONE");
      await queueIdle();

      const mails = readyMails();
      expect(mails).toHaveLength(1);
      const [mail] = mails;
      expect(mail.to).toBe(owner.email);
      expect(mail.subject).toBe("Votre export de données est prêt");
      expect(mail.meta.resourceId).toBe(done.id);
      expect(mail.text).toContain("/settings/data");
      const expiry = new Intl.DateTimeFormat("fr-FR", {
        timeZone: "Europe/Paris",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      }).format(new Date(done.expiresAt as string));
      expect(mail.text).toContain(expiry);
    });

    it("n'envoie jamais de lien porteur : ni l'identifiant d'export, ni URL de stockage, ni jeton", () => {
      const [mail] = readyMails();
      for (const body of [mail.text, mail.html]) {
        expect(body).not.toMatch(/token|X-Amz|minio|presign|\.zip|\/download/i);
        expect(body).not.toContain(mail.meta.resourceId as string);
      }
    });

    it("écrit l'email dans la langue de l'organisation quand defaultLocale vaut en", async () => {
      await app.basePrisma.organization.update({ where: { id: orgId }, data: { defaultLocale: "en" } });
      try {
        const before = readyMails().length;
        expect((await requestExport()).status).toBe("DONE");
        await queueIdle();

        const mails = readyMails();
        expect(mails).toHaveLength(before + 1);
        expect(mails[before].subject).toBe("Your data export is ready");
        expect(mails[before].text).toContain("/settings/data");
      } finally {
        await app.basePrisma.organization.update({ where: { id: orgId }, data: { defaultLocale: "fr" } });
      }
    });

    it("n'envoie rien quand le SMTP n'est pas configuré (lu par la configuration d'instance)", async () => {
      const before = readyMails().length;
      const host = process.env.SMTP_HOST;
      delete process.env.SMTP_HOST;
      try {
        expect((await requestExport()).status).toBe("DONE");
        await queueIdle();
      } finally {
        if (host !== undefined) process.env.SMTP_HOST = host;
      }
      expect(readyMails()).toHaveLength(before);
    });

    it("garde l'export DONE et téléchargeable quand l'envoi de l'email échoue", async () => {
      app.fakeMailer.failNext = true;
      const done = await requestExport();
      await queueIdle();

      expect(done.status).toBe("DONE");
      const res = await fetch(`${app.baseUrl}${EXPORTS}/${done.id}/download`, { headers: { cookie: owner.cookie } });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    });

    it("ne gèle pas la file quand l'envoi de l'email ne rend jamais la main", async () => {
      const spy = vi.spyOn(app.fakeMailer, "send").mockImplementation(() => new Promise<void>(() => undefined));
      const previous = timingHolder.timing.mailTimeoutMs;
      timingHolder.timing.mailTimeoutMs = SHORT_MAIL_TIMEOUT_MS;
      try {
        const done = await requestExport();
        await queueIdle();
        expect(done.status).toBe("DONE");
        expect(spy).toHaveBeenCalled();
      } finally {
        timingHolder.timing.mailTimeoutMs = previous;
        spy.mockRestore();
      }
    });
  });

  describe("récupération au démarrage", () => {
    it("passe FAILED INTERRUPTED les exports PENDING et RUNNING périmés, sans toucher aux DONE", async () => {
      await queueIdle();
      const pending = await insertExport("PENDING", { createdAt: staleDate() });
      const running = await insertExport("RUNNING", { period: "2026-01", createdAt: staleDate(), startedAt: staleDate() });
      const done = await insertExport("DONE", { period: "2026-02", kind: "INVOICES" });

      const recovered = await job.recoverInterrupted();

      expect(recovered).toBe(2);
      for (const id of [pending.id, running.id]) {
        const after = await row(id);
        expect(after.status).toBe("FAILED");
        expect(after.errorCode).toBe("INTERRUPTED");
        expect(after.finishedAt).not.toBeNull();
      }
      expect((await row(done.id)).status).toBe("DONE");
    });

    it("s'exécute à l'amorçage de l'application", async () => {
      const pending = await insertExport("PENDING", { period: "2026-03", createdAt: staleDate() });

      await job.onApplicationBootstrap();

      expect((await row(pending.id)).status).toBe("FAILED");
    });

    it("couvre aussi les exports mensuels des factures et signale la fin de la récupération (plan 04-18)", async () => {
      const { ExportMaintenanceJob } = await import("./export-maintenance.job");
      const { AdvisoryLockService } = await import("../jobs/advisory-lock.service");
      const fresh = new ExportMaintenanceJob(storage as never, app._nestApp.get(AdvisoryLockService), runner);
      const settled = vi.fn();
      void fresh.recovered.then(settled);
      const pending = await insertExport("PENDING", { period: "2025-04", kind: "INVOICES", createdAt: staleDate() });
      const running = await insertExport("RUNNING", {
        period: "2025-05",
        kind: "INVOICES",
        createdAt: staleDate(),
        startedAt: staleDate(),
      });

      await Promise.resolve();
      expect(settled).not.toHaveBeenCalled();
      await fresh.onApplicationBootstrap();
      await fresh.recovered;

      expect(settled).toHaveBeenCalledTimes(1);
      for (const id of [pending.id, running.id]) {
        const after = await row(id);
        expect(after.status).toBe("FAILED");
        expect(after.errorCode).toBe("INTERRUPTED");
      }
    });
  });

  describe("récupération : seulement les lignes périmées (W9-24)", () => {
    it("ne touche pas à l'export vivant d'une autre instance (PENDING ou RUNNING récent), y compris au démarrage", async () => {
      await queueIdle();
      const livePending = await insertExport("PENDING", { period: "2025-06", kind: "INVOICES" });
      const liveRunning = await insertExport("RUNNING", { period: "2025-07", kind: "INVOICES", startedAt: new Date() });
      // Créé il y a longtemps mais démarré à l'instant : l'âge se mesure depuis startedAt.
      const requeued = await insertExport("RUNNING", {
        period: "2025-08",
        kind: "INVOICES",
        createdAt: staleDate(),
        startedAt: new Date(),
      });

      expect(await job.recoverInterrupted()).toBe(0);
      await job.onApplicationBootstrap();

      for (const id of [livePending.id, liveRunning.id, requeued.id]) {
        expect((await row(id)).status).not.toBe("FAILED");
      }
      await app.basePrisma.orgExport.deleteMany({ where: { id: { in: [livePending.id, liveRunning.id, requeued.id] } } });
    });

    it("mesure l'âge depuis startedAt, à défaut createdAt, au seuil de péremption partagé", async () => {
      await queueIdle();
      const { EXPORT_STALE_AFTER_MS } = await import("./org-export.service");
      const justInside = new Date(Date.now() - EXPORT_STALE_AFTER_MS + 30_000);
      const justOutside = new Date(Date.now() - EXPORT_STALE_AFTER_MS - 1000);
      const inside = await insertExport("RUNNING", { period: "2025-09", kind: "INVOICES", createdAt: justInside, startedAt: justInside });
      const outside = await insertExport("PENDING", { period: "2025-10", kind: "INVOICES", createdAt: justOutside });

      expect(await job.recoverInterrupted()).toBe(1);

      expect((await row(inside.id)).status).toBe("RUNNING");
      expect((await row(outside.id)).status).toBe("FAILED");
      await app.basePrisma.orgExport.delete({ where: { id: inside.id } });
    });

    it("04 IN-03 : une ligne dont l'âge vaut exactement le seuil est périmée (borne incluse, comme la liste)", async () => {
      await queueIdle();
      const { EXPORT_STALE_AFTER_MS } = await import("./org-export.service");
      const now = new Date();
      const atThreshold = new Date(now.getTime() - EXPORT_STALE_AFTER_MS);
      const exact = await insertExport("PENDING", { period: "2025-12", kind: "INVOICES", createdAt: atThreshold });

      expect(await job.recoverInterrupted(now)).toBe(1);

      expect(await row(exact.id)).toMatchObject({ status: "FAILED", errorCode: "INTERRUPTED" });
    });

    it("le passage quotidien récupère aussi les orphelins périmés (sinon un export mensuel resterait RUNNING)", async () => {
      await queueIdle();
      const orphan = await insertExport("RUNNING", { period: "2025-11", kind: "INVOICES", createdAt: staleDate(), startedAt: staleDate() });

      await job.cleanupDaily();

      const after = await row(orphan.id);
      expect(after.status).toBe("FAILED");
      expect(after.errorCode).toBe("INTERRUPTED");
    });
  });

  describe("nettoyage quotidien", () => {
    const key = (name: string): string => `exports/${orgId}/${name}.zip`;
    const put = (objectKey: string): void => {
      storage.store.set(objectKey, Buffer.from("zip"));
    };
    const now = new Date();

    it("retire l'archive expirée du stockage et garde la ligne : DONE, expirée, sans clé d'objet", async () => {
      put(key("expired"));
      put(key("fresh"));
      const expired = await insertExport("DONE", { objectKey: key("expired"), expiresAt: new Date(now.getTime() - MS_PER_DAY), period: "2026-04", kind: "INVOICES" });
      const fresh = await insertExport("DONE", { objectKey: key("fresh"), expiresAt: new Date(now.getTime() + MS_PER_DAY), period: "2026-05", kind: "INVOICES" });

      const cleaned = await job.cleanupExpired(now);

      expect(cleaned).toBe(1);
      expect(storage.store.has(key("expired"))).toBe(false);
      const after = await row(expired.id);
      expect(after.status).toBe("DONE");
      expect(after.objectKey).toBeNull();
      expect(storage.store.has(key("fresh"))).toBe(true);
      expect((await row(fresh.id)).objectKey).toBe(key("fresh"));
      const list = await (await fetch(`${app.baseUrl}${EXPORTS}`, { headers: { cookie: owner.cookie } })).json();
      expect((list as OrgExportListDto).invoices.find((item) => item.id === expired.id)?.expired).toBe(true);
    });

    it("répond 410 EXPORT_EXPIRED au téléchargement d'une archive expirée déjà nettoyée", async () => {
      const expired = await insertExport("DONE", { expiresAt: new Date(now.getTime() - MS_PER_DAY), period: "2026-06", kind: "INVOICES" });

      const res = await fetch(`${app.baseUrl}${EXPORTS}/${expired.id}/download`, { headers: { cookie: owner.cookie } });

      expect(res.status).toBe(410);
      expect(((await res.json()) as { code: string }).code).toBe("EXPORT_EXPIRED");
    });

    it("garde la clé quand le retrait échoue (nouvel essai au prochain passage) et ne s'interrompt pas", async () => {
      put(key("stuck"));
      put(key("fine"));
      const stuck = await insertExport("DONE", { objectKey: key("stuck"), expiresAt: new Date(now.getTime() - MS_PER_DAY), period: "2026-07", kind: "INVOICES" });
      const fine = await insertExport("DONE", { objectKey: key("fine"), expiresAt: new Date(now.getTime() - MS_PER_DAY), period: "2026-08", kind: "INVOICES" });
      const original = storage.removeObjectKeys.bind(storage);
      const spy = vi.spyOn(storage, "removeObjectKeys").mockImplementation(async (bucket, keys) => {
        if (keys.includes(key("stuck"))) throw new Error("stockage indisponible");
        return original(bucket, keys);
      });
      try {
        expect(await job.cleanupExpired(now)).toBe(1);
      } finally {
        spy.mockRestore();
      }

      expect((await row(stuck.id)).objectKey).toBe(key("stuck"));
      expect((await row(fine.id)).objectKey).toBeNull();
      expect(await job.cleanupExpired(now)).toBe(1);
      expect((await row(stuck.id)).objectKey).toBeNull();
    });

    it("ne retire jamais un objet hors du préfixe d'export de l'org, même sur une ligne expirée", async () => {
      const foreign = "proposals/some-proposal/signed.pdf";
      put(foreign);
      const tampered = await insertExport("DONE", { objectKey: foreign, expiresAt: new Date(now.getTime() - MS_PER_DAY), period: "2026-09", kind: "INVOICES" });

      await job.cleanupExpired(now);

      expect(storage.store.has(foreign)).toBe(true);
      expect((await row(tampered.id)).objectKey).toBe(foreign);
    });
  });

  describe("garde de préfixe (W9-28)", () => {
    it("refuse une clé qui porte le préfixe de l'org mais contient « .. », sans journaliser la clé", async () => {
      const traversal = `exports/${orgId}/../../proposals/some-proposal/signed.pdf`;
      storage.store.set(traversal, Buffer.from("pdf"));
      const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      const tampered = await insertExport("DONE", {
        objectKey: traversal,
        expiresAt: new Date(Date.now() - MS_PER_DAY),
        period: "2024-08",
        kind: "INVOICES",
      });
      try {
        await job.cleanupExpired(new Date());

        expect(storage.store.has(traversal)).toBe(true);
        expect((await row(tampered.id)).objectKey).toBe(traversal);
        const logged = errors.mock.calls.map((call) => String(call[0])).join("\n");
        expect(logged).toContain(`Export ${tampered.id} : clé d'objet hors du préfixe d'export, retrait refusé`);
        expect(logged).not.toContain("signed.pdf");
      } finally {
        errors.mockRestore();
      }
    });
  });

  describe("planification", () => {
    it("enregistre la tâche org-exports-cleanup à 04:00, heure de Paris", () => {
      const cron = schedulerRegistry.getCronJob(CLEANUP_LOCK_KEY);

      expect(cron.cronTime.source).toBe("0 4 * * *");
      expect(cron.cronTime.timeZone).toBe("Europe/Paris");
    });

    it("n'exécute le nettoyage que sous le verrou consultatif org-exports-cleanup", async () => {
      const objectKey = `exports/${orgId}/locked.zip`;
      storage.store.set(objectKey, Buffer.from("zip"));
      const locked = await insertExport("DONE", {
        objectKey,
        expiresAt: new Date(Date.now() - MS_PER_DAY),
        period: "2026-10",
        kind: "INVOICES",
      });
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("SELECT pg_advisory_lock(hashtext($1))", [CLEANUP_LOCK_KEY]);
        await job.cleanupDaily();
        expect((await row(locked.id)).objectKey).toBe(objectKey);
        await holder.query("SELECT pg_advisory_unlock(hashtext($1))", [CLEANUP_LOCK_KEY]);
      } finally {
        await holder.end();
      }

      await job.cleanupDaily();

      expect((await row(locked.id)).objectKey).toBeNull();
    });
  });
});
