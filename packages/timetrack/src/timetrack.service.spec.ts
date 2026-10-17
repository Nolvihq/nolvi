import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotFoundException } from "@nestjs/common";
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

  it("listByOrg retourne les entrées de l'org, triées date desc, mappées en DTO", async () => {
    const list = await service.listByOrg(ORG_A);
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((e) => typeof e.hourlyRate === "string")).toBe(true);
    // Org B ne voit aucune entrée d'org A.
    const listB = await service.listByOrg(ORG_B);
    expect(listB.length).toBe(0);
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

    it("le DTO (create + list) n'expose jamais costRate", async () => {
      const dto = await service.createTimeEntry(ORG_A, "user-cost", entryInput("dto sans coût"));
      expect("costRate" in dto).toBe(false);
      const list = await service.listByOrg(ORG_A);
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((e) => !("costRate" in e))).toBe(true);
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
});
