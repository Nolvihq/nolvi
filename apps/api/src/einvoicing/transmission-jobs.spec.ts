import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakePaAdapter } from "@kessel/einvoicing";
import type { InvoiceDto } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { createIssuableClient, seedIssuableIdentity } from "../test-helpers/legal-fixtures";
import { setActive, signup, type TestApp } from "../test-helpers/time-fixtures";

// Deux garanties de la piste A sans test dédié ailleurs (EINV-02, EINV-03) : la ligne d'outbox disparaît avec la
// transaction d'émission qui l'a écrite (D-07), et les crons d'envoi et de relevé ont la cadence, le fuseau et le
// verrou consultatif décidés (D-09, A4).

const CREATE_ORG = "/api/auth/organization/create";

describe("outbox atomique et crons de transmission (real Postgres)", () => {
  let app: TestApp;
  const fake = new FakePaAdapter();

  const post = (cookie: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${app.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true, paPort: fake });
  });

  afterAll(async () => {
    await app?.stop();
  });

  it("une transaction d'émission annulée après le crochet ne laisse aucune ligne de transmission ni événement", async () => {
    const { TransmissionOutboxService } = await import("./transmission-outbox.service");
    const owner = await signup(app, "Atomic");
    const res = await post(owner.cookie, CREATE_ORG, {
      name: "Atomic",
      slug: `atomic-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    const orgId = ((await res.json()) as { id: string }).id;
    await setActive(app, owner.cookie, orgId);
    await seedIssuableIdentity(app, orgId);
    const clientOrgId = await createIssuableClient(app, orgId);
    const draft = await post(owner.cookie, "/api/invoices", {
      dueDate: "2035-01-01T00:00:00.000Z",
      clientOrgId,
      freeLines: [
        { sourceType: "FREE", description: "Conseil", quantity: "1", unitPrice: "50", vatRate: 0.2, position: 0 },
      ],
    });
    const invoiceId = ((await draft.json()) as { id: string }).id;
    expect((await post(owner.cookie, `/api/invoices/${invoiceId}/issue`)).status).toBe(201);
    // Émise avant la connexion : aucune ligne, le crochet réel ne l'a pas vue.
    await app.basePrisma.eInvoiceConnection.create({
      data: { orgId, status: "ACTIVE", activatedAt: new Date(Date.now() - 60_000) },
    });
    const hook = app._nestApp.get(TransmissionOutboxService);
    const dto = { id: invoiceId, orgId, docType: "INVOICE", correctedInvoiceId: null, buyerSnapshot: null } as InvoiceDto;
    const count = () => app.basePrisma.invoiceTransmission.count({ where: { invoiceId } });

    await expect(
      app.basePrisma.$transaction(async (tx) => {
        await hook.onIssued(tx, dto);
        expect(await tx.invoiceTransmission.count({ where: { invoiceId } })).toBe(1);
        throw new Error("échec après le crochet");
      }),
    ).rejects.toThrow("échec après le crochet");
    expect(await count()).toBe(0);

    // Anti faux vert : la même transaction menée à terme écrit bien la ligne.
    await app.basePrisma.$transaction((tx) => hook.onIssued(tx, dto));
    expect(await count()).toBe(1);
  });

  describe.each([
    ["einvoice-dispatch", "* * * * *", "transmission-dispatch.job", "TransmissionDispatchJob", "dispatchDue"],
    ["einvoice-poll", "*/2 * * * *", "transmission-poll.job", "TransmissionPollJob", "pollAll"],
  ] as const)("cron %s", (name, expression, file, className, method) => {
    it("est planifié à la cadence décidée en Europe/Paris", async () => {
      const { SchedulerRegistry } = await import("@nestjs/schedule");
      const cron = (app._nestApp.get(SchedulerRegistry) as InstanceType<typeof SchedulerRegistry>).getCronJob(name);

      expect(cron.cronTime.source).toBe(expression);
      expect(cron.cronTime.timeZone).toBe("Europe/Paris");
    });

    it("cède au verrou consultatif tenu ailleurs, puis travaille une fois libéré, sans jamais lever", async () => {
      const mod = (await import(`./${file}`)) as Record<string, new (...a: never[]) => { run(): Promise<void> }>;
      const job = app._nestApp.get(mod[className]) as { run(): Promise<void> } & Record<string, unknown>;
      const service = (job as unknown as Record<string, Record<string, () => Promise<number>>>)[
        name === "einvoice-dispatch" ? "dispatch" : "poll"
      ];
      const spy = vi.spyOn(service, method).mockResolvedValue(0);
      const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await holder.connect();
      try {
        await holder.query("SELECT pg_advisory_lock(hashtext($1))", [name]);
        await expect(job.run()).resolves.toBeUndefined();
        expect(spy).not.toHaveBeenCalled();
        await holder.query("SELECT pg_advisory_unlock(hashtext($1))", [name]);
      } finally {
        await holder.end();
      }

      await job.run();
      expect(spy).toHaveBeenCalledTimes(1);

      spy.mockRejectedValueOnce(new Error("panne"));
      await expect(job.run()).resolves.toBeUndefined();
      spy.mockRestore();
    });
  });
});
