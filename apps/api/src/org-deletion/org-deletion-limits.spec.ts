import { Logger } from "@nestjs/common";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ACCOUNT_ERROR_CODE } from "@kessel/shared";
import { bootTestApp } from "../test-app";
import { FAULT_SECRET, injectClientFault } from "../test-helpers/pg-client-faults";
import { signup, TEST_PASSWORD, type SignedUp, type TestApp } from "../test-helpers/time-fixtures";
import { codeOf, downloadFreshExport, orgIdOf, postDeletion, rowCounts } from "./deletion-fixtures";

// Suppression d'organisation : connexion dédiée tardive, délais de la transaction, état relu sous le verrou
// (W9-37, W9-38). Postgres réel, un seul boot, limite de débit désactivée (série de requêtes par utilisateur).

const BOOT_TIMEOUT_MS = 180_000;
const AGENCY = "agence";
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const SHORT_LOCK_TIMEOUT_MS = 300;
const SHORT_STATEMENT_TIMEOUT_MS = 100;
const TRIGGER_SLEEP_SECONDS = 1;
const WAIT_POLL_MS = 50;
const WAIT_TIMEOUT_MS = 10_000;

interface DeletionLimits {
  timeouts: { lockMs: number; statementMs: number };
}

describe("e2e suppression d'organisation : délais et état relu sous verrou (RGPD-02 — real PG)", () => {
  let app: TestApp;
  let limits: DeletionLimits;

  beforeAll(async () => {
    app = await bootTestApp({ disableThrottle: true });
    const { OrgDeletionService } = await import("./org-deletion.service");
    limits = app._nestApp.get(OrgDeletionService) as unknown as DeletionLimits;
  }, BOOT_TIMEOUT_MS);

  afterAll(async () => {
    await app?.stop();
  });

  const body = (password: string = TEST_PASSWORD) => ({ password, orgName: AGENCY, keepInvoices: true });
  const readyOwner = async (label: string): Promise<{ owner: SignedUp; orgId: string }> => {
    const owner = await signup(app, label);
    const orgId = await orgIdOf(app, owner.userId);
    await app.basePrisma.organization.update({ where: { id: orgId }, data: { name: AGENCY } });
    await downloadFreshExport(app, owner.cookie);
    return { owner, orgId };
  };
  // Un second client tient le verrou de ligne de l'org : la suppression bloque sur son FOR UPDATE.
  const holdOrgLock = async (orgId: string): Promise<{ release: () => Promise<void> }> => {
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    await holder.query("BEGIN");
    await holder.query(`SELECT "id" FROM "organization" WHERE "id" = $1 FOR UPDATE`, [orgId]);
    return {
      release: async () => {
        await holder.query("ROLLBACK");
        await holder.end();
      },
    };
  };
  const waitForLockWaiter = async (): Promise<void> => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    for (;;) {
      const rows = await app.basePrisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE '%FOR UPDATE%' AND query ILIKE '%"organization"%'`;
      if (rows[0].n > 0) return;
      if (Date.now() > deadline) throw new Error("aucune suppression en attente du verrou");
      await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
    }
  };
  const loggedErrors = (spy: { mock: { calls: unknown[][] } }): string =>
    spy.mock.calls.map((call) => String(call[0])).join("\n");

  it("W9-37 : une requête refusée (mot de passe faux) n'ouvre aucune connexion dédiée", async () => {
    const { owner } = await readyOwner("del-lim-conn");
    // Échauffement : le pool partagé a déjà ses connexions pour ce type de requête.
    expect((await postDeletion(app, owner.cookie, body("Wr0ng-Password!"))).status).toBe(403);
    const connect = vi.spyOn(pg.Client.prototype, "connect");
    try {
      const res = await postDeletion(app, owner.cookie, body("Wr0ng-Password!"));

      expect(res.status).toBe(403);
      expect(await codeOf(res)).toBe(ACCOUNT_ERROR_CODE.INVALID_PASSWORD);
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  it("W10-40 : le client dédié écoute « error » avant connect() ; une erreur émise est journalisée par code, sans plantage", async () => {
    const { owner } = await readyOwner("del-lim-err");
    const fault = injectClientFault("error-after-connect");
    const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      const res = await postDeletion(app, owner.cookie, body());

      expect(res.status).toBe(204);
      expect(fault.listenersAtConnect).toBeGreaterThanOrEqual(1);
      const logged = loggedErrors(errors);
      expect(logged).toContain("57P01");
      expect(logged).not.toContain(FAULT_SECRET);
    } finally {
      fault.restore();
      errors.mockRestore();
    }
  });

  it("W10-40 : une connexion dédiée qui échoue ferme le client et ne supprime rien", async () => {
    const { owner, orgId } = await readyOwner("del-lim-conn-fail");
    const fault = injectClientFault("connect-fails");
    const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      const res = await postDeletion(app, owner.cookie, body());

      expect(res.status).toBe(500);
      expect(fault.ended).toBe(1);
    } finally {
      fault.restore();
      errors.mockRestore();
    }
    expect((await rowCounts(app, orgId, owner.userId)).organization).toBe(1);
  });

  it("W9-37 : un verrou de l'org qui dépasse lock_timeout répond 503 sans rien supprimer, journalisé par code", async () => {
    const { owner, orgId } = await readyOwner("del-lim-lock");
    const previous = limits.timeouts.lockMs;
    limits.timeouts.lockMs = SHORT_LOCK_TIMEOUT_MS;
    const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const lock = await holdOrgLock(orgId);
    try {
      const res = await postDeletion(app, owner.cookie, body());

      expect(res.status).toBe(503);
      expect(await res.text()).not.toMatch(/lock|canceling|postgres/i);
      const logged = loggedErrors(errors);
      expect(logged).toContain("55P03");
      expect(logged).not.toMatch(/canceling statement|could not obtain lock/i);
    } finally {
      await lock.release();
      limits.timeouts.lockMs = previous;
      errors.mockRestore();
    }
    expect((await rowCounts(app, orgId, owner.userId)).organization).toBe(1);

    expect((await postDeletion(app, owner.cookie, body())).status).toBe(204);
  });

  it("W9-37 : une instruction qui dépasse statement_timeout répond 503 et la transaction est annulée", async () => {
    const { owner, orgId } = await readyOwner("del-lim-stmt");
    const previous = limits.timeouts.statementMs;
    limits.timeouts.statementMs = SHORT_STATEMENT_TIMEOUT_MS;
    const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    await app.basePrisma.$executeRawUnsafe(`
      CREATE FUNCTION kessel_test_slow_org_delete() RETURNS trigger AS $$
      BEGIN
        IF OLD."id" = '${orgId}' THEN PERFORM pg_sleep(${TRIGGER_SLEEP_SECONDS}); END IF;
        RETURN OLD;
      END $$ LANGUAGE plpgsql`);
    await app.basePrisma.$executeRawUnsafe(
      `CREATE TRIGGER kessel_test_slow_org_delete BEFORE DELETE ON "organization" FOR EACH ROW EXECUTE FUNCTION kessel_test_slow_org_delete()`,
    );
    try {
      const res = await postDeletion(app, owner.cookie, body());

      expect(res.status).toBe(503);
      expect(loggedErrors(errors)).toContain("57014");
      expect(loggedErrors(errors)).not.toMatch(/canceling statement/i);
    } finally {
      limits.timeouts.statementMs = previous;
      errors.mockRestore();
      await app.basePrisma.$executeRawUnsafe(`DROP TRIGGER kessel_test_slow_org_delete ON "organization"`);
      await app.basePrisma.$executeRawUnsafe(`DROP FUNCTION kessel_test_slow_org_delete()`);
    }
    const rows = await rowCounts(app, orgId, owner.userId);
    expect(rows.organization).toBe(1);
    expect(rows.user).toBe(1);
  });

  it("W9-38 : l'export prêt est relu sous le verrou : un export qui cesse d'être prêt pendant l'attente refuse la suppression (409)", async () => {
    const { owner, orgId } = await readyOwner("del-lim-reread");
    const lock = await holdOrgLock(orgId);
    let pending: Promise<Response>;
    try {
      // Le contrôle préalable passe (export prêt), puis la suppression attend le verrou de l'org.
      pending = postDeletion(app, owner.cookie, body());
      await waitForLockWaiter();
      await app.basePrisma.orgExport.updateMany({ where: { orgId, kind: "RGPD" }, data: { downloadedAt: null } });
    } finally {
      await lock.release();
    }

    const res = await pending;

    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe(ACCOUNT_ERROR_CODE.EXPORT_NOT_DOWNLOADED);
    expect((await rowCounts(app, orgId, owner.userId)).organization).toBe(1);
  });

  it("W9-38 : un export prêt tout près des limites (créé il y a 23 h 55, expire dans une minute) reste accepté sous le verrou", async () => {
    const { owner, orgId } = await readyOwner("del-lim-boundary");
    const nearLimit = new Date(Date.now() - (MS_PER_DAY - 5 * MS_PER_MINUTE));
    await app.basePrisma.orgExport.updateMany({
      where: { orgId, kind: "RGPD" },
      data: { createdAt: nearLimit, expiresAt: new Date(Date.now() + MS_PER_MINUTE) },
    });

    const res = await postDeletion(app, owner.cookie, body());

    expect(res.status).toBe(204);
  });
});
