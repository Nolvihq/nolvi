import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'ISOLATION CROSS-TENANT de TimerSession (Phase 5, TIME-02, T-05-01/T-05-02) — real Postgres, AUCUN mock.
// [BLOCKING] Schéma poussé depuis schema.prisma sur Postgres réel AVANT assertions.
// Org B ne lit/maj/supprime JAMAIS le chrono d'Org A ; l'unicité (orgId, userId) (D-02) est garantie par la base.

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db

const ORG_A = "org-ts-iso-A";
const ORG_B = "org-ts-iso-B";
const USER_1 = "user-1";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("timersession-isolation: Org B cannot read/write Org A TimerSession (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let projectAId: string;
  let projectBId: string;
  let sessionAId: string;

  async function seedProject(orgId: string, label: string): Promise<string> {
    const contact = await forOrg(orgId).contact.create({
      data: { name: `Client ${label}`, email: `${label}@org.test` } as never,
    });
    const deal = await forOrg(orgId).deal.create({
      data: { title: `Deal ${label}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${label}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: `Project ${label}`,
        budgetSnapshot: { total: 10000 },
      } as never,
    });
    return (project as { id: string }).id;
  }

  beforeAll(async () => {
    pg = await startPostgres();

    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(packageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: packageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-ts-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-ts-b" } });

    projectAId = await seedProject(ORG_A, "a");
    projectBId = await seedProject(ORG_B, "b");

    const now = new Date();
    const sessionA = await forOrg(ORG_A).timerSession.create({
      data: {
        userId: USER_1,
        projectId: projectAId,
        state: "RUNNING",
        startedAt: now,
        segmentStartedAt: now,
      } as never,
    });
    sessionAId = (sessionA as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  async function readAState(): Promise<string> {
    const row = await basePrisma.timerSession.findUniqueOrThrow({ where: { id: sessionAId } });
    return row.state;
  }

  it("anti faux-vert : forOrg(org-A) voit son propre chrono (1 ligne, orgId réel)", async () => {
    const ownA = await forOrg(ORG_A).timerSession.findMany();
    expect(ownA).toHaveLength(1);
    expect(ownA[0]?.orgId).toBe(ORG_A);
    expect(ownA[0]?.state).toBe("RUNNING");
  });

  it("Org B ne lit JAMAIS un chrono d'Org A (findMany + findFirst ciblé)", async () => {
    expect(await forOrg(ORG_B).timerSession.findMany()).toEqual([]);
    expect(await forOrg(ORG_B).timerSession.findFirst({ where: { userId: USER_1 } })).toBeNull();
  });

  it("Org B ne modifie JAMAIS un chrono d'Org A (updateMany -> count 0, état inchangé)", async () => {
    const res = await forOrg(ORG_B).timerSession.updateMany({
      where: { userId: USER_1 },
      data: { state: "PAUSED" } as never,
    });
    expect(res.count).toBe(0);
    expect(await readAState()).toBe("RUNNING");
  });

  it("Org B ne supprime JAMAIS un chrono d'Org A (deleteMany -> count 0)", async () => {
    const res = await forOrg(ORG_B).timerSession.deleteMany({ where: { userId: USER_1 } });
    expect(res.count).toBe(0);
    expect(await basePrisma.timerSession.count()).toBe(1);
  });

  it("D-02 : un second chrono pour le même (orgId, userId) est rejeté par la base (P2002)", async () => {
    let caught: unknown;
    try {
      await forOrg(ORG_A).timerSession.create({
        data: { userId: USER_1, projectId: projectAId, state: "PAUSED", startedAt: new Date() } as never,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught, "la création doublon doit échouer").toBeDefined();
    expect((caught as { code?: string }).code).toBe("P2002");
    expect(await basePrisma.timerSession.count()).toBe(1);
  });

  it("l'unicité est par (orgId, userId) : le même userId peut avoir son chrono dans Org B", async () => {
    const sessionB = await forOrg(ORG_B).timerSession.create({
      data: { userId: USER_1, projectId: projectBId, state: "PAUSED", startedAt: new Date() } as never,
    });
    expect((sessionB as { orgId: string }).orgId).toBe(ORG_B);
    expect(await basePrisma.timerSession.count()).toBe(2);
    expect(await readAState()).toBe("RUNNING");
  });

  it("défauts : accumulatedSeconds 0, billable true, description null, segmentStartedAt null", async () => {
    const created = await forOrg(ORG_B).timerSession.findFirstOrThrow({ where: { userId: USER_1 } });
    expect(created.accumulatedSeconds).toBe(0);
    expect(created.billable).toBe(true);
    expect(created.description).toBeNull();
    expect(created.segmentStartedAt).toBeNull();
  });
});
