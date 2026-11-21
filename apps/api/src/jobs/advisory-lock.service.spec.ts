import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { CONNECT_ERROR_CODE, FAULT_SECRET, injectClientFault } from "../test-helpers/pg-client-faults";
import { AdvisoryLockService } from "./advisory-lock.service";

describe("AdvisoryLockService (Postgres réel)", () => {
  let stop: () => Promise<void>;
  let service: AdvisoryLockService;

  beforeAll(async () => {
    const pg = await startPostgres();
    stop = pg.stop;
    process.env.DATABASE_URL = pg.uri;
    service = new AdvisoryLockService();
  }, 120_000);

  afterAll(async () => {
    await stop?.();
  });

  it("n'exécute fn qu'une fois pour deux appels concurrents sur la même clé", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = service.runExclusive("job-a", async () => {
      calls += 1;
      await gate;
      return "ok";
    });
    // laisse le premier appel prendre le verrou avant le second
    await new Promise((r) => setTimeout(r, 300));
    const second = await service.runExclusive("job-a", async () => {
      calls += 1;
      return "bis";
    });
    expect(second).toEqual({ ran: false });
    release();
    expect(await first).toEqual({ ran: true, result: "ok" });
    expect(calls).toBe(1);
  });

  it("libère le verrou quand fn lève", async () => {
    await expect(
      service.runExclusive("job-throw", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await service.runExclusive("job-throw", async () => 42)).toEqual({ ran: true, result: 42 });
  });

  it("exécute en parallèle des clés différentes", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = service.runExclusive("job-a2", async () => {
      await gate;
      return "a";
    });
    await new Promise((r) => setTimeout(r, 300));
    const b = await service.runExclusive("job-b2", async () => "b");
    expect(b).toEqual({ ran: true, result: "b" });
    release();
    expect(await a).toEqual({ ran: true, result: "a" });
  });

  it("W10-40 : le client dédié écoute « error » avant connect() ; une erreur émise est journalisée par code", async () => {
    const fault = injectClientFault("error-after-connect");
    const errors = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    try {
      expect(await service.runExclusive("job-err", async () => "ok")).toEqual({ ran: true, result: "ok" });
      await new Promise((r) => setTimeout(r, 50));

      expect(fault.listenersAtConnect).toBeGreaterThanOrEqual(1);
      const logged = errors.mock.calls.map((call) => String(call[0])).join(" ");
      expect(logged).toContain("57P01");
      expect(logged).not.toContain(FAULT_SECRET);
    } finally {
      fault.restore();
      errors.mockRestore();
    }
  });

  it("W10-40 : une connexion qui échoue ferme le client et propage l'erreur", async () => {
    const fault = injectClientFault("connect-fails");
    try {
      await expect(service.runExclusive("job-conn-fail", async () => "jamais")).rejects.toMatchObject({
        code: CONNECT_ERROR_CODE,
      });
      expect(fault.ended).toBe(1);
    } finally {
      fault.restore();
    }
  });
});
