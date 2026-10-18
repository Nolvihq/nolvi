import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'INTÉGRATION de l'agrégation temps par projet (TIME-06 / TIME-03) — Postgres RÉEL via
// Testcontainers, AUCUN mock. Prouve les invariants du read-model consommé par la facturation (Phase 2)
// et la rentabilité (Phase 4) :
//   - SPLIT billable / non-billable : minutes ET coût séparés par le FILTER (WHERE billable) Postgres ;
//   - COÛT EXACT en SQL numeric : sum((durationMinutes::numeric / 60) * hourlyRate), arrondi à 2 décimales,
//     renvoyé en STRING (Pitfall 2 — jamais Number(), précision Decimal préservée) ;
//   - UNE SEULE requête GROUP BY (pas de N+1) ;
//   - ISOLATION cross-org (T-01-13) : les entrées d'une AUTRE org ne sont JAMAIS comptées (WHERE orgId).
// Le schéma est poussé sur le Postgres réel AVANT les assertions. DATABASE_URL est fixé sur l'URI du
// conteneur AVANT l'import dynamique du service + du client @kessel/db (Kysely `db` lit l'URL à la
// construction — instanciation paresseuse via dynamic import).

const here = dirname(fileURLToPath(import.meta.url)); // apps/api/src/time-entries
const dbPackageDir = resolve(here, "../../../../packages/shared/db"); // packages/shared/db

const ORG_A = "org-aggregate-A";
const ORG_B = "org-aggregate-B";
const ORG_EMPTY = "org-aggregate-empty";

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type TimeAggregateServiceCtor = typeof import("./time-aggregate.service").TimeAggregateService;

describe("TimeAggregateService: agrégation billable/non-billable par projet + isolation org (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<TimeAggregateServiceCtor>;

  let projectAId: string;
  let projectBId: string;

  // Seed la chaîne FK d'un Project scopé org : Contact -> Deal -> Proposal -> Project (hourlyRate figé).
  async function seedProject(orgId: string, slugSuffix: string, hourlyRate: string): Promise<string> {
    const contact = await forOrg(orgId).contact.create({
      data: { name: `Client ${slugSuffix}`, email: `c-${slugSuffix}@agg.test` } as never,
    });
    const deal = await forOrg(orgId).deal.create({
      data: { title: `Deal ${slugSuffix}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${slugSuffix}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: `Project ${slugSuffix}`,
        budgetSnapshot: { total: 10000 },
        hourlyRate,
      } as never,
    });
    return (project as { id: string }).id;
  }

  async function addEntry(
    orgId: string,
    projectId: string,
    durationMinutes: number,
    billable: boolean,
    hourlyRate: string,
    status: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED" = "DRAFT",
  ): Promise<void> {
    await forOrg(orgId).timeEntry.create({
      data: {
        projectId,
        userId: "user-seed",
        date: new Date("2026-07-02"),
        durationMinutes,
        description: "seed",
        billable,
        hourlyRate,
        status,
      } as never,
    });
  }

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel (crée Project + TimeEntry + FK).
    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    // Fixer DATABASE_URL AVANT d'importer @kessel/db (Kysely db) + le service.
    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { TimeAggregateService } = await import("./time-aggregate.service");
    service = new TimeAggregateService();

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-agg-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-agg-b" } });

    // Projet org-A, taux 100.00 : 3 entrées (2 billable = 90 min, 1 non-billable = 120 min).
    projectAId = await seedProject(ORG_A, "A", "100.00");
    await addEntry(ORG_A, projectAId, 60, true, "100.00"); // 1.0h * 100 = 100.00 billable
    await addEntry(ORG_A, projectAId, 30, true, "100.00", "SUBMITTED"); // 0.5h * 100 =  50.00 billable
    await addEntry(ORG_A, projectAId, 120, false, "100.00", "APPROVED"); // 2.0h * 100 = 200.00 non-billable
    // D-18 / P4 D-04 : saisies REJECTED hors agrégat (comme la rentabilité).
    await addEntry(ORG_A, projectAId, 45, true, "100.00", "REJECTED");
    await addEntry(ORG_A, projectAId, 15, false, "100.00", "REJECTED");

    // Projet org-B, taux 100.00 : 1 entrée billable — NE DOIT JAMAIS apparaître dans l'agrégat d'org A.
    projectBId = await seedProject(ORG_B, "B", "100.00");
    await addEntry(ORG_B, projectBId, 200, true, "100.00");
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("SPLIT billable/non-billable (TIME-06/03) : minutes et coût séparés, coût en string Decimal exact", async () => {
    const agg = await service.aggregateByProject(ORG_A);
    // Une seule ligne : le projet A (pas de projet B — WHERE orgId).
    expect(agg.length).toBe(1);
    const p = agg.find((a) => a.projectId === projectAId);
    expect(p).toBeDefined();
    expect(p!.billableMinutes).toBe(90);
    expect(p!.nonBillableMinutes).toBe(120);
    // Coût = SUM(minutes/60 * taux) en SQL numeric, arrondi 2 décimales, STRING (jamais Number).
    expect(p!.billableCost).toBe("150.00");
    expect(p!.nonBillableCost).toBe("200.00");
    expect(typeof p!.billableCost).toBe("string");
    expect(typeof p!.nonBillableCost).toBe("string");
  });

  it("D-18 : les saisies REJECTED ne sont comptées ni en minutes ni en valeur ; DRAFT/SUBMITTED/APPROVED oui", async () => {
    const single = await service.aggregateForProject(ORG_A, projectAId);
    expect(single!.billableMinutes).toBe(90); // 60 DRAFT + 30 SUBMITTED, sans les 45 REJECTED
    expect(single!.nonBillableMinutes).toBe(120); // 120 APPROVED, sans les 15 REJECTED
    expect(single!.billableCost).toBe("150.00");
    expect(single!.nonBillableCost).toBe("200.00");
  });

  it("ISOLATION cross-org (T-01-13) : le projet d'une AUTRE org n'est jamais compté", async () => {
    const agg = await service.aggregateByProject(ORG_A);
    expect(agg.some((a) => a.projectId === projectBId)).toBe(false);
    // Anti faux-vert : org B voit bien SON projet (et pas celui de A).
    const aggB = await service.aggregateByProject(ORG_B);
    expect(aggB.length).toBe(1);
    expect(aggB[0].projectId).toBe(projectBId);
    expect(aggB[0].billableMinutes).toBe(200);
  });

  it("org sans entrées -> [] (aucune ligne)", async () => {
    const agg = await service.aggregateByProject(ORG_EMPTY);
    expect(agg).toEqual([]);
  });

  it("aggregateForProject : agrégat d'un projet unique scopé org, null si absent", async () => {
    const single = await service.aggregateForProject(ORG_A, projectAId);
    expect(single).not.toBeNull();
    expect(single!.billableMinutes).toBe(90);
    expect(single!.billableCost).toBe("150.00");

    const none = await service.aggregateForProject(ORG_A, "00000000-0000-0000-0000-000000000000");
    expect(none).toBeNull();
  });
});
