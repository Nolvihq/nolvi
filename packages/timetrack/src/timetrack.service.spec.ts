import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { TIME_ENTRY_ERRORS, TIMER_ERRORS } from "@kessel/shared";
import { startPostgres } from "../../../tests/setup/testcontainers";

// Test d'INTÉGRATION du domaine TimeEntry (TIME-01/TIME-04) — real Postgres via Testcontainers, AUCUN mock.
// Prouve les invariants critiques de la fondation temps :
//   - SNAPSHOT atomique : createTimeEntry copie Project.hourlyRate dans TimeEntry.hourlyRate (T momentané) ;
//   - IMMUTABILITÉ (TIME-04) : modifier Project.hourlyRate APRÈS coup ne touche JAMAIS l'entrée existante ;
//   - IDOR (T-01-05) : createTimeEntry sur un projectId d'une AUTRE org -> NotFoundException (404).
// Le schéma est poussé sur le Postgres réel AVANT les assertions (sinon faux positif type-only).
// DATABASE_URL est fixé sur l'URI du conteneur AVANT l'import dynamique du service + du client @kessel/db
// (le client Prisma lit l'URL à la construction du module — instanciation paresseuse via dynamic import).

const here = dirname(fileURLToPath(import.meta.url)); // packages/timetrack/src
const dbPackageDir = resolve(here, "../../shared/db"); // packages/shared/db

const ORG_A = "org-timetrack-A";
const ORG_B = "org-timetrack-B";

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type TimetrackServiceCtor = typeof import("./timetrack.service").TimetrackService;

describe("TimetrackService: snapshot atomique du taux + immutabilité + IDOR (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<TimetrackServiceCtor>;

  // Projet d'org-A avec un taux initial de 100.00 (le snapshot doit figer cette valeur).
  let projectAId: string;

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel (crée Project + TimeEntry + FK).
    // Bin Prisma invoqué via `node <bin>` (cross-platform ; évite spawnSync npx.cmd EINVAL Windows).
    const require = createRequire(import.meta.url);
    const prismaBin = resolve(
      dirname(require.resolve("prisma/package.json")),
      "build",
      "index.js",
    );
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    // Fixer DATABASE_URL AVANT d'importer le client Prisma + le service (qui importe @kessel/db).
    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    const { TimetrackService } = await import("./timetrack.service");
    service = new TimetrackService();

    // 2 orgs (basePrisma — table d'identité, hors scoping).
    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-tt-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-tt-b" } });

    // Chaîne de dépendances FK pour un Project org-A : Contact -> Deal -> Proposal -> Project.
    const contactA = await forOrg(ORG_A).contact.create({
      data: { name: "Client A", email: "a@org-a.test" } as never,
    });
    const dealA = await forOrg(ORG_A).deal.create({
      data: { title: "Deal A", contactId: (contactA as { id: string }).id, status: "WON" } as never,
    });
    const proposalA = await forOrg(ORG_A).proposal.create({
      data: {
        dealId: (dealA as { id: string }).id,
        title: "Proposition A",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const projectA = await forOrg(ORG_A).project.create({
      data: {
        dealId: (dealA as { id: string }).id,
        proposalId: (proposalA as { id: string }).id,
        title: "Project A",
        budgetSnapshot: { total: 10000 },
        hourlyRate: "100.00", // taux initial — le snapshot doit figer cette valeur
      } as never,
    });
    projectAId = (projectA as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("SNAPSHOT : createTimeEntry copie Project.hourlyRate (100.00) dans TimeEntry.hourlyRate", async () => {
    const dto = await service.createTimeEntry(ORG_A, "user-A", {
      projectId: projectAId,
      date: "2026-07-02",
      durationMinutes: 90,
      description: "Dev feature X",
    });

    // Prisma.Decimal.toString() normalise "100.00" -> "100" (decimal.js) — value préservée, pattern crm.service.
    expect(dto.hourlyRate).toBe("100");
    expect(dto.status).toBe("DRAFT");
    expect(dto.billable).toBe(true); // défaut opt-out (TIME-03)
    expect(dto.durationMinutes).toBe(90);
    expect(dto.userId).toBe("user-A");
  });

  it("IMMUTABILITÉ (TIME-04) : changer Project.hourlyRate n'altère PAS le hourlyRate des entrées existantes", async () => {
    // 1. Créer une entrée au taux courant (100.00).
    const dto = await service.createTimeEntry(ORG_A, "user-A", {
      projectId: projectAId,
      date: "2026-07-02",
      durationMinutes: 60,
      description: "Entrée snapshot",
    });
    expect(dto.hourlyRate).toBe("100");

    // 2. Changer le taux du projet APRÈS coup (100.00 -> 200.00).
    await forOrg(ORG_A).project.update({
      where: { id: projectAId },
      data: { hourlyRate: "200.00" },
    });

    // 3. Relire l'entrée : son snapshot reste figé à 100.00 (jamais 200.00).
    const reread = await forOrg(ORG_A).timeEntry.findFirst({ where: { id: dto.id } });
    expect(reread).not.toBeNull();
    expect((reread as { hourlyRate: { toString(): string } }).hourlyRate.toString()).toBe("100");

    // Remettre le taux à 100.00 pour ne pas polluer les autres tests.
    await forOrg(ORG_A).project.update({
      where: { id: projectAId },
      data: { hourlyRate: "100.00" },
    });
  });

  it("IDOR (T-01-05) : createTimeEntry sur un projectId d'une AUTRE org -> NotFoundException (404)", async () => {
    // Org B tente de créer une entrée sur le projet d'Org A : project.findFirst scopé forOrg(B) -> null.
    await expect(
      service.createTimeEntry(ORG_B, "user-B", {
        projectId: projectAId,
        date: "2026-07-02",
        durationMinutes: 30,
        description: "Tentative IDOR",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("IDOR : createTimeEntry sur un projectId inexistant -> NotFoundException (404)", async () => {
    await expect(
      service.createTimeEntry(ORG_A, "user-A", {
        projectId: "00000000-0000-0000-0000-000000000000",
        date: "2026-07-02",
        durationMinutes: 30,
        description: "Projet inexistant",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("isolation org : forOrg(A) voit ses entrées (DTO taux string), forOrg(B) n'en voit aucune", async () => {
    const rows = await forOrg(ORG_A).timeEntry.findMany({});
    expect(rows.length).toBeGreaterThan(0);
    const rowsB = await forOrg(ORG_B).timeEntry.findMany({});
    expect(rowsB.length).toBe(0);
  });

  describe("projet non ACTIVE (WR-08)", () => {
    const input = (description: string) => ({
      projectId: projectAId,
      date: "2026-07-04",
      durationMinutes: 30,
      description,
    });
    const setProjectStatus = (status: string) =>
      forOrg(ORG_A).project.update({ where: { id: projectAId }, data: { status } as never });

    it.each(["COMPLETED", "CANCELLED"])(
      "createTimeEntry sur projet %s -> 400 PROJECT_NOT_ACTIVE, aucune ligne créée",
      async (status) => {
        const before = await forOrg(ORG_A).timeEntry.count({});
        await setProjectStatus(status);
        try {
          const err = await service.createTimeEntry(ORG_A, "user-A", input("clos")).catch((e: unknown) => e);
          expect(err).toBeInstanceOf(BadRequestException);
          expect((err as Error).message).toBe(TIMER_ERRORS.PROJECT_NOT_ACTIVE);
        } finally {
          await setProjectStatus("ACTIVE");
        }
        expect(await forOrg(ORG_A).timeEntry.count({})).toBe(before);
      },
    );

    it("createTimeEntry sur projet ACTIVE fonctionne", async () => {
      const dto = await service.createTimeEntry(ORG_A, "user-A", input("actif"));
      expect(dto.projectId).toBe(projectAId);
    });

    it("createWithin (arrêt du chrono) réussit encore sur projet COMPLETED", async () => {
      await setProjectStatus("COMPLETED");
      try {
        const dto = await forOrg(ORG_A).$transaction((tx) =>
          service.createWithin(tx, "user-A", input("chrono arrêté")),
        );
        expect(dto.projectId).toBe(projectAId);
      } finally {
        await setProjectStatus("ACTIVE");
      }
    });
  });

  it("updateTimeEntry modifie description/durée mais JAMAIS le hourlyRate (snapshot figé)", async () => {
    const created = await service.createTimeEntry(ORG_A, "user-A", {
      projectId: projectAId,
      date: "2026-07-02",
      durationMinutes: 45,
      description: "avant",
    });
    const updated = await service.updateTimeEntry(ORG_A, "user-A", created.id, {
      description: "après",
      durationMinutes: 120,
    });
    expect(updated.description).toBe("après");
    expect(updated.durationMinutes).toBe(120);
    expect(updated.hourlyRate).toBe("100"); // inchangé (snapshot figé)
  });

  describe("SNAPSHOT coût interne (D-02)", () => {
    const entryInput = (description: string) => ({
      projectId: projectAId,
      date: "2026-07-03",
      durationMinutes: 60,
      description,
    });
    const readCost = async (id: string): Promise<string | null> => {
      const row = await basePrisma.timeEntry.findFirst({ where: { id } });
      const cost = (row as unknown as { costRate: { toString(): string } | null }).costRate;
      return cost === null ? null : cost.toString();
    };

    it("fige MemberProfile.costRate sur l'entrée, et un changement ultérieur ne réécrit pas l'historique", async () => {
      await forOrg(ORG_A).memberProfile.create({
        data: { userId: "user-cost", costRate: "42.50" } as never,
      });
      const first = await service.createTimeEntry(ORG_A, "user-cost", entryInput("coût initial"));
      expect(await readCost(first.id)).toBe("42.5");

      await forOrg(ORG_A).memberProfile.update({
        where: { orgId_userId: { orgId: ORG_A, userId: "user-cost" } },
        data: { costRate: "99.00" },
      });
      expect(await readCost(first.id)).toBe("42.5"); // historique intact
      const second = await service.createTimeEntry(ORG_A, "user-cost", entryInput("coût modifié"));
      expect(await readCost(second.id)).toBe("99");
    });

    it("membre sans MemberProfile -> costRate null (jamais 0)", async () => {
      const dto = await service.createTimeEntry(ORG_A, "user-no-profile", entryInput("sans profil"));
      expect(await readCost(dto.id)).toBeNull();
    });

    it("profil avec costRate null -> costRate null", async () => {
      await forOrg(ORG_A).memberProfile.create({ data: { userId: "user-null-cost" } as never });
      const dto = await service.createTimeEntry(ORG_A, "user-null-cost", entryInput("profil sans coût"));
      expect(await readCost(dto.id)).toBeNull();
    });

    it("le profil du même userId dans une AUTRE org n'est jamais utilisé", async () => {
      await forOrg(ORG_B).memberProfile.create({
        data: { userId: "user-shared", costRate: "11.00" } as never,
      });
      const dto = await service.createTimeEntry(ORG_A, "user-shared", entryInput("profil autre org"));
      expect(await readCost(dto.id)).toBeNull();
    });

    it("le DTO (create + update) n'expose jamais costRate", async () => {
      const dto = await service.createTimeEntry(ORG_A, "user-cost", entryInput("dto sans coût"));
      expect("costRate" in dto).toBe(false);
      const updated = await service.updateTimeEntry(ORG_A, "user-cost", dto.id, { durationMinutes: 61 });
      expect("costRate" in updated).toBe(false);
    });
  });

  it("deleteTimeEntry supprime l'entrée de l'org", async () => {
    const created = await service.createTimeEntry(ORG_A, "user-A", {
      projectId: projectAId,
      date: "2026-07-02",
      durationMinutes: 15,
      description: "à supprimer",
    });
    await service.deleteTimeEntry(ORG_A, "user-A", created.id);
    const gone = await forOrg(ORG_A).timeEntry.findFirst({ where: { id: created.id } });
    expect(gone).toBeNull();
  });

  describe("Plan 05-03 : description nullable, tâche, createWithin, submitWeek", () => {
    const base = (extra: Record<string, unknown> = {}) => ({
      projectId: projectAId,
      date: "2026-10-13",
      durationMinutes: 30,
      ...extra,
    });

    async function seedProject(title: string): Promise<string> {
      const contact = await forOrg(ORG_A).contact.create({
        data: { name: `Client ${title}`, email: `${title}@org-a.test` } as never,
      });
      const deal = await forOrg(ORG_A).deal.create({
        data: { title, contactId: (contact as { id: string }).id, status: "WON" } as never,
      });
      const proposal = await forOrg(ORG_A).proposal.create({
        data: {
          dealId: (deal as { id: string }).id,
          title,
          bodyJson: { type: "doc", content: [] },
          status: "SIGNED",
        } as never,
      });
      const project = await forOrg(ORG_A).project.create({
        data: {
          dealId: (deal as { id: string }).id,
          proposalId: (proposal as { id: string }).id,
          title,
          budgetSnapshot: { total: 1 },
          hourlyRate: "50.00",
        } as never,
      });
      return (project as { id: string }).id;
    }

    it("description absente -> null ; blanche -> null ; rognée sinon", async () => {
      const none = await service.createTimeEntry(ORG_A, "user-desc", base());
      expect(none.description).toBeNull();
      expect(none.invoicedAt).toBeNull();
      const blank = await service.createTimeEntry(ORG_A, "user-desc", base({ description: "  " }));
      expect(blank.description).toBeNull();
      const trimmed = await service.createTimeEntry(ORG_A, "user-desc", base({ description: " Maquettes " }));
      expect(trimmed.description).toBe("Maquettes");
      expect("costRate" in trimmed).toBe(false);
    });

    it("taskId d'un autre projet -> 400 TASK_NOT_IN_PROJECT ; tâche du projet -> persistée", async () => {
      const otherProject = await seedProject("autre-projet");
      const foreign = await basePrisma.task.create({
        data: { projectId: otherProject, title: "Etrangere", position: 0 },
      });
      const own = await basePrisma.task.create({
        data: { projectId: projectAId, title: "Design", position: 0 },
      });
      const attempt = service.createTimeEntry(ORG_A, "user-task", base({ taskId: foreign.id }));
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(TIME_ENTRY_ERRORS.TASK_NOT_IN_PROJECT);
      const ok = await service.createTimeEntry(ORG_A, "user-task", base({ taskId: own.id }));
      expect(ok.taskId).toBe(own.id);
    });

    it("createWithin utilise la transaction de l'appelant : rollback => aucune saisie", async () => {
      await expect(
        forOrg(ORG_A).$transaction(async (tx) => {
          await service.createWithin(tx, "user-rollback", base());
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      const rows = await basePrisma.timeEntry.findMany({ where: { userId: "user-rollback" } });
      expect(rows).toHaveLength(0);
    });

    it("submitWeek ne soumet que les DRAFT non facturées de l'appelant dans la fenêtre", async () => {
      const mk = (userId: string, date: string) => service.createTimeEntry(ORG_A, userId, base({ date }));
      const in1 = await mk("user-sw", "2026-10-12");
      const in2 = await mk("user-sw", "2026-10-18");
      const outside = await mk("user-sw", "2026-10-19");
      const rejected = await mk("user-sw", "2026-10-14");
      const foreign = await mk("user-sw-B", "2026-10-14");
      const invoiced = await mk("user-sw", "2026-10-15");
      await forOrg(ORG_A).timeEntry.update({ where: { id: rejected.id }, data: { status: "REJECTED" } as never });
      await forOrg(ORG_A).timeEntry.update({ where: { id: invoiced.id }, data: { invoicedAt: new Date() } as never });

      const res = await service.submitWeek(ORG_A, "user-sw", { from: "2026-10-12", to: "2026-10-18" });
      expect(res).toEqual({ submitted: 2 });

      const statusOf = async (id: string) =>
        ((await basePrisma.timeEntry.findFirst({ where: { id } })) as unknown as { status: string }).status;
      expect(await statusOf(in1.id)).toBe("SUBMITTED");
      expect(await statusOf(in2.id)).toBe("SUBMITTED");
      expect(await statusOf(outside.id)).toBe("DRAFT");
      expect(await statusOf(rejected.id)).toBe("REJECTED");
      expect(await statusOf(foreign.id)).toBe("DRAFT");
      expect(await statusOf(invoiced.id)).toBe("DRAFT");
    });
  });
});
