import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'ISOLATION CROSS-TENANT de TimeEntry (TIME-01, T-01-04) — real Postgres, AUCUN mock.
// [BLOCKING] Schéma poussé sur Postgres réel AVANT assertions (sinon faux positif type-only).
// Valide l'ajout de TimeEntry à SCOPED_MODELS : Org B ne lit/maj/supprime JAMAIS une TimeEntry d'Org A,
// avec garde-fou anti faux-vert (forOrg(org RÉEL).timeEntry.findMany() > 0 — orgId pas fantôme, T-1-10).
//
// TimeEntry est directement scopé (colonne orgId, pattern Payment/Proposal) : orgId injecté par forOrg
// dans le where (read/update/delete) et dans data (create). L'isolation ne dépend PAS de la query d'IDs
// mais du mécanisme central forOrg — les assertions passent donc TOUJOURS par forOrg(ORG_B), pas basePrisma.

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db

const ORG_A = "org-te-iso-A";
const ORG_B = "org-te-iso-B";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("timeentry-isolation: Org B cannot read/write Org A TimeEntry (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;

  // id de la TimeEntry créée côté org-A (org-B ne doit jamais l'atteindre)
  let entryAId: string;

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel (crée Project + TimeEntry + FK).
    const require = createRequire(import.meta.url);
    const prismaBin = resolve(
      dirname(require.resolve("prisma/package.json")),
      "build",
      "index.js",
    );
    const schemaPath = resolve(packageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: packageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-te-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-te-b" } });

    // org-A : chaîne de dépendances FK d'une TimeEntry (Contact -> Deal -> Proposal -> Project), via forOrg(A).
    const contactA = await forOrg(ORG_A).contact.create({
      data: { name: "Client A", email: "a@org-a.test" } as never,
    });
    const dealA = await forOrg(ORG_A).deal.create({
      data: { title: "Deal A", contactId: (contactA as { id: string }).id, status: "WON" } as never,
    });
    const propA = await forOrg(ORG_A).proposal.create({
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
        proposalId: (propA as { id: string }).id,
        title: "Project A",
        budgetSnapshot: { total: 10000 },
      } as never,
    });

    // TimeEntry org-A via forOrg (orgId injecté, pas fourni à la main).
    const entryA = await forOrg(ORG_A).timeEntry.create({
      data: {
        projectId: (projectA as { id: string }).id,
        userId: "user-A",
        date: new Date(),
        durationMinutes: 60,
        description: "T",
        hourlyRate: "100.00",
        status: "DRAFT",
      } as never,
    });
    entryAId = (entryA as { id: string }).id;
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("anti faux-vert : forOrg(org-A) voit sa propre TimeEntry (>0) — orgId pas fantôme", async () => {
    const ownA = await forOrg(ORG_A).timeEntry.findMany();
    expect(ownA.length).toBeGreaterThan(0);
    expect(ownA.every((e) => e.orgId === ORG_A)).toBe(true);
  });

  it("Org B ne lit JAMAIS une TimeEntry d'Org A (findMany scopé)", async () => {
    const visibleToB = await forOrg(ORG_B).timeEntry.findMany();
    expect(visibleToB.some((e) => e.id === entryAId)).toBe(false);
    expect(visibleToB.every((e) => e.orgId === ORG_B)).toBe(true);
  });

  it("Org B ne lit pas la TimeEntry d'A par findFirst ciblé sur son id", async () => {
    const found = await forOrg(ORG_B).timeEntry.findFirst({ where: { id: entryAId } });
    expect(found).toBeNull();
  });

  it("Org B ne peut PAS modifier une TimeEntry d'Org A (updateMany affecte 0 ligne)", async () => {
    const res = await forOrg(ORG_B).timeEntry.updateMany({
      where: { id: entryAId },
      data: { description: "hacked" },
    });
    expect(res.count).toBe(0);
    // L'entrée d'A garde sa description originale.
    const stillA = await forOrg(ORG_A).timeEntry.findFirst({ where: { id: entryAId } });
    expect((stillA as { description: string } | null)?.description).toBe("T");
  });

  it("Org B ne peut PAS supprimer une TimeEntry d'Org A (deleteMany affecte 0 ligne)", async () => {
    const res = await forOrg(ORG_B).timeEntry.deleteMany({ where: { id: entryAId } });
    expect(res.count).toBe(0);
    // L'entrée d'A survit (basePrisma non scopé confirme).
    const total = await basePrisma.timeEntry.count({ where: { id: entryAId } });
    expect(total).toBe(1);
  });
});
