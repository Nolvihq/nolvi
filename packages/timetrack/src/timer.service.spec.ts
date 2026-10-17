import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { TIME_ENTRY_ERRORS, TIMER_ERRORS, TimeEntryStatus, TimerState } from "@kessel/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";

// Test d'INTÉGRATION du chrono persisté (TIME-02) — real Postgres via Testcontainers.
// Le temps est simulé en passant `now` explicitement (pas de fake timers).

const here = dirname(fileURLToPath(import.meta.url));
const dbPackageDir = resolve(here, "../../shared/db");

const ORG = "org-timer";
const ORG_B = "org-timer-b";
const USER = "user-timer";
const MIN = 60_000;
const T0 = new Date("2026-10-12T09:00:00.000Z");
const at = (minutes: number, seconds = 0): Date => new Date(T0.getTime() + minutes * MIN + seconds * 1000);

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type TimerServiceCtor = typeof import("./timer.service").TimerService;

describe("TimerService (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<TimerServiceCtor>;
  let projectId: string;
  let project2Id: string;
  let projectBId: string;
  let taskId: string;
  let taskOfP2Id: string;

  async function seedProject(orgId: string, title: string, hourlyRate: string): Promise<string> {
    const contact = await forOrg(orgId).contact.create({
      data: { name: `Client ${title}`, email: `${title}@org.test` } as never,
    });
    const deal = await forOrg(orgId).deal.create({
      data: { title: `Deal ${title}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${title}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title,
        budgetSnapshot: { total: "0.00" },
        hourlyRate,
      } as never,
    });
    return (project as { id: string }).id;
  }

  const sessionRows = () => basePrisma.timerSession.findMany({ where: { orgId: ORG, userId: USER } });
  const entryRows = () => basePrisma.timeEntry.findMany({ where: { orgId: ORG, userId: USER } });

  beforeAll(async () => {
    pg = await startPostgres();

    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { TimetrackService } = await import("./timetrack.service");
    const { TimerService } = await import("./timer.service");
    service = new TimerService(new TimetrackService());

    await basePrisma.organization.create({ data: { id: ORG, name: "Org Timer", slug: "org-timer" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org Timer B", slug: "org-timer-b" } });

    projectId = await seedProject(ORG, "P1", "100.00");
    project2Id = await seedProject(ORG, "P2", "150.00");
    projectBId = await seedProject(ORG_B, "PB", "80.00");
    taskId = ((await basePrisma.task.create({ data: { projectId, title: "Tâche 1", position: 0 } })) as { id: string }).id;
    taskOfP2Id = (
      (await basePrisma.task.create({ data: { projectId: project2Id, title: "Tâche P2", position: 0 } })) as {
        id: string;
      }
    ).id;
    await forOrg(ORG).memberProfile.create({ data: { userId: USER, costRate: "40.00" } as never });
  });

  beforeEach(async () => {
    await basePrisma.timerSession.deleteMany({});
    await basePrisma.timeEntry.deleteMany({});
    await basePrisma.project.updateMany({ where: { id: { in: [projectId, project2Id] } }, data: { status: "ACTIVE" } });
    await basePrisma.task.upsert({
      where: { id: taskId },
      update: {},
      create: { id: taskId, projectId, title: "Tâche 1", position: 0 },
    });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  describe("cycle de vie", () => {
    it("current() sans session -> null", async () => {
      expect(await service.current(ORG, USER, T0)).toBeNull();
    });

    it("start(projet ACTIVE) -> RUNNING, écoulé 0, billable true par défaut, titres résolus", async () => {
      const res = await service.start(ORG, USER, { projectId }, T0);
      expect(res.stopped).toBeNull();
      expect(res.timer.state).toBe(TimerState.RUNNING);
      expect(res.timer.elapsedSeconds).toBe(0);
      expect(res.timer.billable).toBe(true);
      expect(res.timer.projectTitle).toBe("P1");
      expect(res.timer.taskId).toBeNull();
      expect(res.timer.taskTitle).toBeNull();
      expect(res.timer.startedAtDate).toBe("2026-10-12");
      expect(res.timer.serverNow).toBe(T0.toISOString());
    });

    it("current() recalcule l'écoulé depuis la base (survit à toute déconnexion client)", async () => {
      await service.start(ORG, USER, { projectId, taskId }, T0);
      const cur = await service.current(ORG, USER, at(42, 30));
      expect(cur?.elapsedSeconds).toBe(42 * 60 + 30);
      expect(cur?.taskTitle).toBe("Tâche 1");
    });

    it("start -> pause -> resume -> stop : UNE saisie DRAFT, durée = segments RUNNING, snapshot taux", async () => {
      await service.start(ORG, USER, { projectId, taskId, description: "Dev API", billable: false }, T0);

      const paused = await service.pause(ORG, USER, at(10));
      expect(paused.state).toBe(TimerState.PAUSED);
      expect(paused.elapsedSeconds).toBe(600);
      const [pausedRow] = await sessionRows();
      expect((pausedRow as { accumulatedSeconds: number }).accumulatedSeconds).toBe(600);
      expect((pausedRow as { segmentStartedAt: Date | null }).segmentStartedAt).toBeNull();

      // 1 h plus tard, toujours 600 s : la pause ne compte pas.
      expect((await service.current(ORG, USER, at(70)))?.elapsedSeconds).toBe(600);

      const resumed = await service.resume(ORG, USER, at(70));
      expect(resumed.state).toBe(TimerState.RUNNING);

      const { entry, truncated } = await service.stop(ORG, USER, at(75));
      expect(truncated).toBe(false);
      expect(entry.durationMinutes).toBe(15);
      expect(entry.status).toBe(TimeEntryStatus.DRAFT);
      expect(entry.billable).toBe(false);
      expect(entry.description).toBe("Dev API");
      expect(entry.taskId).toBe(taskId);
      expect(entry.hourlyRate).toBe("100");

      const rows = await entryRows();
      expect(rows).toHaveLength(1);
      expect(String((rows[0] as { costRate: { toString(): string } }).costRate)).toBe("40");
      expect(await sessionRows()).toHaveLength(0);
    });

    it("pause déjà PAUSED et resume déjà RUNNING sont idempotents", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      const resumed = await service.resume(ORG, USER, at(1));
      expect(resumed.state).toBe(TimerState.RUNNING);
      const p1 = await service.pause(ORG, USER, at(5));
      const p2 = await service.pause(ORG, USER, at(9));
      expect(p2.state).toBe(TimerState.PAUSED);
      expect(p2.elapsedSeconds).toBe(p1.elapsedSeconds);
      expect(p2.elapsedSeconds).toBe(300);
    });

    it("pause/resume/stop sans session -> NotFoundException NO_ACTIVE", async () => {
      for (const op of [
        () => service.pause(ORG, USER, T0),
        () => service.resume(ORG, USER, T0),
        () => service.stop(ORG, USER, T0),
      ]) {
        const err = await op().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(NotFoundException);
        expect((err as Error).message).toBe(TIMER_ERRORS.NO_ACTIVE);
      }
    });

    it.each([
      [29, 1],
      [90, 2],
      [0, 1],
    ])("stop après %i s -> %i min (arrondi, minimum 1)", async (seconds, minutes) => {
      await service.start(ORG, USER, { projectId }, T0);
      const { entry, truncated } = await service.stop(ORG, USER, at(0, seconds));
      expect(entry.durationMinutes).toBe(minutes);
      expect(truncated).toBe(false);
    });

    it("stop après 30 h -> 1440 min avec truncated=true", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      const { entry, truncated } = await service.stop(ORG, USER, at(30 * 60));
      expect(entry.durationMinutes).toBe(1440);
      expect(truncated).toBe(true);
    });

    it("date de la saisie = jour Paris du premier démarrage (22:30Z = 00:30 Paris le lendemain)", async () => {
      const start = new Date("2026-10-11T22:30:00.000Z");
      await service.start(ORG, USER, { projectId }, start);
      const { entry } = await service.stop(ORG, USER, new Date("2026-10-12T10:00:00.000Z"));
      expect(entry.date.slice(0, 10)).toBe("2026-10-12");
    });

    it("description blanche -> saisie sans description (null)", async () => {
      await service.start(ORG, USER, { projectId, description: "  " }, T0);
      const { entry } = await service.stop(ORG, USER, at(5));
      expect(entry.description).toBeNull();
    });
  });

  describe("remplacement, concurrence et gardes", () => {
    it("start pendant un chrono RUNNING -> arrête l'ancien (20 min) et démarre le nouveau, atomiquement", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      const res = await service.start(ORG, USER, { projectId: project2Id }, at(20));
      expect(res.stopped?.entry.durationMinutes).toBe(20);
      expect(res.stopped?.entry.projectId).toBe(projectId);
      expect(res.timer.projectId).toBe(project2Id);
      expect(res.timer.state).toBe(TimerState.RUNNING);
      expect(await sessionRows()).toHaveLength(1);
      expect(await entryRows()).toHaveLength(1);
    });

    it("start pendant un chrono PAUSED -> l'entrée arrêtée n'utilise que l'accumulé", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      await service.pause(ORG, USER, at(7));
      const res = await service.start(ORG, USER, { projectId: project2Id }, at(120));
      expect(res.stopped?.entry.durationMinutes).toBe(7);
      expect(await sessionRows()).toHaveLength(1);
    });

    it("deux stop concurrents -> UNE seule saisie, l'autre est refusé (409 ou 404)", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      const results = await Promise.allSettled([service.stop(ORG, USER, at(10)), service.stop(ORG, USER, at(10))]);
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(
        rejected[0].reason instanceof ConflictException || rejected[0].reason instanceof NotFoundException,
      ).toBe(true);
      expect(await entryRows()).toHaveLength(1);
      expect(await sessionRows()).toHaveLength(0);
    });

    it("projet COMPLETED -> BadRequestException PROJECT_NOT_ACTIVE, aucune session", async () => {
      await basePrisma.project.update({ where: { id: projectId }, data: { status: "COMPLETED" } });
      const err = await service.start(ORG, USER, { projectId }, T0).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toBe(TIMER_ERRORS.PROJECT_NOT_ACTIVE);
      expect(await sessionRows()).toHaveLength(0);
    });

    it("tâche d'un autre projet -> BadRequestException TASK_NOT_IN_PROJECT", async () => {
      const err = await service.start(ORG, USER, { projectId, taskId: taskOfP2Id }, T0).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as Error).message).toBe(TIME_ENTRY_ERRORS.TASK_NOT_IN_PROJECT);
      expect(await sessionRows()).toHaveLength(0);
    });

    it("projet d'une autre org -> NotFoundException PROJECT_NOT_FOUND", async () => {
      const err = await service.start(ORG, USER, { projectId: projectBId }, T0).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundException);
      expect((err as Error).message).toBe(TIMER_ERRORS.PROJECT_NOT_FOUND);
      expect(await sessionRows()).toHaveLength(0);
    });

    it("isolation org : le chrono de ORG est invisible et intact depuis ORG_B", async () => {
      await service.start(ORG, USER, { projectId }, T0);
      expect(await service.current(ORG_B, USER, at(1))).toBeNull();
      await expect(service.stop(ORG_B, USER, at(1))).rejects.toBeInstanceOf(NotFoundException);
      expect(await sessionRows()).toHaveLength(1);
      expect(await entryRows()).toHaveLength(0);
    });

    it("tâche supprimée pendant le chrono -> stop réussit avec taskId null (temps jamais perdu)", async () => {
      await service.start(ORG, USER, { projectId, taskId }, T0);
      await basePrisma.task.delete({ where: { id: taskId } });
      const { entry } = await service.stop(ORG, USER, at(12));
      expect(entry.taskId).toBeNull();
      expect(entry.durationMinutes).toBe(12);
      expect(await sessionRows()).toHaveLength(0);
    });
  });
});
