import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'ISOLATION CROSS-TENANT d'Invoice (T-02-01) — real Postgres, AUCUN mock.
// [BLOCKING] Schéma poussé sur Postgres réel AVANT assertions (sinon faux positif type-only).
// Valide l'ajout d'Invoice à SCOPED_MODELS : Org B ne lit/maj/supprime JAMAIS une Invoice d'Org A,
// avec garde-fou anti faux-vert (forOrg(org RÉEL).invoice.findMany() > 0 — orgId pas fantôme, T-1-10).
//
// Invoice est directement scopé (colonne orgId, pattern Payment/TimeEntry) : orgId injecté par forOrg
// dans le where (read/update/delete) et dans data (create). Les factures sont free-standing ici
// (projectId/clientOrgId nullable) — l'isolation ne dépend PAS d'une chaîne FK mais du mécanisme
// central forOrg ; les assertions passent donc TOUJOURS par forOrg(ORG_B), jamais basePrisma.

const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, ".."); // packages/shared/db

const ORG_A = "org-inv-iso-A";
const ORG_B = "org-inv-iso-B";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("invoice-isolation: Org B cannot read/write Org A Invoice (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;

  // id de l'Invoice créée côté org-A (org-B ne doit jamais l'atteindre)
  let invoiceAId: string;

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel (crée Invoice + FK).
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

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-inv-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-inv-b" } });

    // Invoice free-standing org-A via forOrg (orgId injecté, pas fourni à la main).
    const invoiceA = await forOrg(ORG_A).invoice.create({
      data: { currency: "EUR" } as never,
    });
    invoiceAId = (invoiceA as { id: string }).id;

    // Invoice free-standing org-B (contrôle positif : B doit voir la sienne).
    await forOrg(ORG_B).invoice.create({ data: { currency: "EUR" } as never });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("anti faux-vert : forOrg(org-A) voit sa propre Invoice (>0) — orgId pas fantôme", async () => {
    const ownA = await forOrg(ORG_A).invoice.findMany();
    expect(ownA.length).toBeGreaterThan(0);
    expect(ownA.every((i) => i.orgId === ORG_A)).toBe(true);
  });

  it("contrôle positif : forOrg(org-B) voit sa propre Invoice (le filtre ne cache pas TOUT)", async () => {
    const ownB = await forOrg(ORG_B).invoice.findMany();
    expect(ownB.length).toBeGreaterThan(0);
    expect(ownB.every((i) => i.orgId === ORG_B)).toBe(true);
  });

  it("Org B ne lit JAMAIS une Invoice d'Org A (findMany scopé)", async () => {
    const visibleToB = await forOrg(ORG_B).invoice.findMany();
    expect(visibleToB.some((i) => i.id === invoiceAId)).toBe(false);
    expect(visibleToB.every((i) => i.orgId === ORG_B)).toBe(true);
  });

  it("Org B ne lit pas l'Invoice d'A par findFirst ciblé sur son id", async () => {
    const found = await forOrg(ORG_B).invoice.findFirst({ where: { id: invoiceAId } });
    expect(found).toBeNull();
  });

  it("Org B ne peut PAS modifier une Invoice d'Org A (updateMany affecte 0 ligne)", async () => {
    const res = await forOrg(ORG_B).invoice.updateMany({
      where: { id: invoiceAId },
      data: { currency: "USD" },
    });
    expect(res.count).toBe(0);
    // L'Invoice d'A garde sa devise originale.
    const stillA = await forOrg(ORG_A).invoice.findFirst({ where: { id: invoiceAId } });
    expect((stillA as { currency: string } | null)?.currency).toBe("EUR");
  });

  it("Org B ne peut PAS supprimer une Invoice d'Org A (deleteMany affecte 0 ligne)", async () => {
    const res = await forOrg(ORG_B).invoice.deleteMany({ where: { id: invoiceAId } });
    expect(res.count).toBe(0);
    // L'Invoice d'A survit (basePrisma non scopé confirme).
    const total = await basePrisma.invoice.count({ where: { id: invoiceAId } });
    expect(total).toBe(1);
  });
});
