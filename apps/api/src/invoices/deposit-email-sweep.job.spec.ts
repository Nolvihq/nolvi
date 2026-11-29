import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bootTestApp } from "../test-app";
import { setActive, signup } from "../test-helpers/time-fixtures";

// 07.1-19 R3 : balayage des e-mails d'acompte restés PENDING (arrêt entre la réservation de l'envoi et l'écriture
// du statut). Postgres réel ; aucune migration : depositEmailStatus et depositEmailAt existent déjà.

const BOOT_TIMEOUT_MS = 180_000;
const CREATE_ORG = "/api/auth/organization/create";
const MS_PER_MINUTE = 60_000;
const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * MS_PER_MINUTE);

type InvoiceEmailService = import("./invoice-email.service").InvoiceEmailService;

interface SweepJob {
  sweep(now?: Date): Promise<number>;
  run(): Promise<void>;
}

describe("e2e balayage des e-mails d'acompte périmés (R3, real PG)", () => {
  let app: Awaited<ReturnType<typeof bootTestApp>>;
  let job: SweepJob;
  let orgId: string;
  let sweepBatch: number;
  let email: InvoiceEmailService;

  const insertInvoice = async (data: {
    status: "PENDING" | "SENT";
    emailAt: Date | null;
    updatedAt?: Date;
  }): Promise<string> => {
    const row = await app.basePrisma.invoice.create({
      data: { orgId, depositEmailStatus: data.status, depositEmailAt: data.emailAt, updatedAt: data.updatedAt },
      select: { id: true },
    });
    return row.id;
  };
  const statusOf = async (id: string): Promise<{ status: string | null; at: Date | null }> => {
    const row = await app.basePrisma.invoice.findUniqueOrThrow({ where: { id } });
    return { status: row.depositEmailStatus, at: row.depositEmailAt };
  };

  beforeAll(async () => {
    app = await bootTestApp();
    const { DepositEmailSweepJob, DEPOSIT_EMAIL_SWEEP_BATCH } = await import("./deposit-email-sweep.job");
    const { InvoiceEmailService } = await import("./invoice-email.service");
    sweepBatch = DEPOSIT_EMAIL_SWEEP_BATCH;
    email = app._nestApp.get(InvoiceEmailService);
    job = app._nestApp.get(DepositEmailSweepJob);
    // Le cron réel (*/10) tourne dans l'app de test : à :00/:10/... il balaie les lignes de la spec avant elle
    // (CI 2026-11-29 00:30:00, « expected 85 to be 100 »). On l'arrête, la spec appelle sweep() elle-même.
    const { SchedulerRegistry } = await import("@nestjs/schedule");
    (app._nestApp.get(SchedulerRegistry) as InstanceType<typeof SchedulerRegistry>).getCronJob("deposit-email-sweep").stop();
    const owner = await signup(app, "sweep-owner");
    const res = await fetch(`${app.baseUrl}${CREATE_ORG}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ name: "SweepOrg", slug: `sweep-${Date.now()}` }),
    });
    expect([200, 201]).toContain(res.status);
    orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  it("passe en FAILED un PENDING réservé il y a 20 minutes", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(20) });

    const swept = await job.sweep();

    expect(swept).toBeGreaterThanOrEqual(1);
    const after = await statusOf(id);
    expect(after.status).toBe("FAILED");
    expect(after.at?.getTime()).toBeGreaterThan(minutesAgo(1).getTime());
  });

  it("passe en FAILED un PENDING sans réservation dont la ligne n'a pas bougé depuis 20 minutes", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: null, updatedAt: minutesAgo(20) });

    await job.sweep();

    expect((await statusOf(id)).status).toBe("FAILED");
  });

  it("laisse PENDING un e-mail réservé il y a 5 minutes", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(5) });

    await job.sweep();

    expect((await statusOf(id)).status).toBe("PENDING");
  });

  it("laisse PENDING un e-mail sans réservation émis à l'instant", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: null });

    await job.sweep();

    expect((await statusOf(id)).status).toBe("PENDING");
  });

  it("ne touche pas un e-mail SENT, même ancien", async () => {
    const sentAt = minutesAgo(120);
    const id = await insertInvoice({ status: "SENT", emailAt: sentAt });

    await job.sweep();

    const after = await statusOf(id);
    expect(after.status).toBe("SENT");
    expect(after.at?.getTime()).toBe(sentAt.getTime());
  });

  it("ne change rien à un second passage", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(30) });
    await job.sweep();
    const first = await statusOf(id);

    const second = await job.sweep();

    expect(second).toBe(0);
    expect(await statusOf(id)).toEqual(first);
  });

  it("run() balaie sous le verrou consultatif sans lever", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(40) });

    await expect(job.run()).resolves.toBeUndefined();

    expect((await statusOf(id)).status).toBe("FAILED");
  });

  it("WR-01 : un e-mail passé à SENT entre la lecture et l'écriture n'est pas réécrit en FAILED", async () => {
    const sentAt = minutesAgo(1);
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(30) });
    const original = email.recordFailedDelivery.bind(email);
    // Simule la course : un renvoi manuel aboutit après le findMany du balayage et avant son écriture.
    const spy = vi.spyOn(email, "recordFailedDelivery").mockImplementation(async (org, invoiceId) => {
      if (invoiceId === id) {
        await app.basePrisma.invoice.update({
          where: { id },
          data: { depositEmailStatus: "SENT", depositEmailAt: sentAt },
        });
      }
      return original(org, invoiceId);
    });

    try {
      await job.sweep();
    } finally {
      spy.mockRestore();
    }

    const after = await statusOf(id);
    expect(after.status).toBe("SENT");
    expect(after.at?.getTime()).toBe(sentAt.getTime());
  });

  it("WR-01 : le compte retourné ne compte que les lignes réellement passées à FAILED", async () => {
    const id = await insertInvoice({ status: "PENDING", emailAt: minutesAgo(30) });
    const original = email.recordFailedDelivery.bind(email);
    const spy = vi.spyOn(email, "recordFailedDelivery").mockImplementation(async (org, invoiceId) => {
      if (invoiceId === id) await app.basePrisma.invoice.update({ where: { id }, data: { depositEmailStatus: "SENT" } });
      return original(org, invoiceId);
    });

    let swept: number;
    try {
      swept = await job.sweep();
    } finally {
      spy.mockRestore();
    }

    expect(swept).toBe(0);
  });

  it("IN-05 : ne charge jamais plus de DEPOSIT_EMAIL_SWEEP_BATCH lignes par passage", async () => {
    const ids: string[] = [];
    for (let index = 0; index <= sweepBatch; index += 1) {
      ids.push(await insertInvoice({ status: "PENDING", emailAt: minutesAgo(60), updatedAt: minutesAgo(60 + index) }));
    }

    const swept = await job.sweep();

    expect(swept).toBe(sweepBatch);
    const remaining = await app.basePrisma.invoice.count({ where: { id: { in: ids }, depositEmailStatus: "PENDING" } });
    expect(remaining).toBe(1);
  });
});
