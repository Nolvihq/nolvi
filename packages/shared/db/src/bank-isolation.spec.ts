import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";

// Test d'ISOLATION CROSS-TENANT de BankStatementImport et BankTransaction (BANK-06, T-05-42) : Postgres réel, AUCUN mock.
// Schéma migré AVANT les assertions (sinon faux positif type-only). Les deux tables portent une colonne orgId directe et
// sont dans SCOPED_MODELS : l'org B ne lit, ne modifie, ne supprime jamais une ligne d'A, et ne peut pas écrire dans A.
// Toutes les assertions passent par forOrg ; le client brut ne sert qu'à vérifier l'état d'A après les tentatives de B.

const ORG_A = "org-bank-iso-A";
const ORG_B = "org-bank-iso-B";
const DAY = new Date("2026-12-01T00:00:00.000Z");
const CREDIT_CENTS = 12_000;
const USER_ID = "user-bank-iso";

type ForOrg = typeof import("./tenant-client").forOrg;
type BasePrisma = typeof import("./client").basePrisma;
type CloseDb = typeof import("./client").closeDb;

describe("bank-isolation: Org B cannot read/write Org A bank statements and credits (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let importAId: string;
  let creditAId: string;

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ forOrg } = await import("./tenant-client"));
    ({ basePrisma, closeDb } = await import("./client"));

    await basePrisma.organization.create({ data: { id: ORG_A, name: "Org A", slug: "org-bank-a" } });
    await basePrisma.organization.create({ data: { id: ORG_B, name: "Org B", slug: "org-bank-b" } });

    // Le client brut ne sert qu'à poser les lignes d'A ; le contrôle positif de B passe par forOrg(B).
    const statementA = await basePrisma.bankStatementImport.create({
      data: { orgId: ORG_A, format: "CSV", periodTo: DAY, creditCount: 1, createdById: USER_ID },
    });
    importAId = statementA.id;
    const creditA = await basePrisma.bankTransaction.create({
      data: {
        orgId: ORG_A,
        importId: importAId,
        valueDate: DAY,
        amountCents: CREDIT_CENTS,
        label: "VIR A",
        fingerprint: "fp-bank-iso-a",
      },
    });
    creditAId = creditA.id;

    const statementB = await forOrg(ORG_B).bankStatementImport.create({
      data: { format: "CSV", periodTo: DAY, creditCount: 1, createdById: USER_ID } as never,
    });
    await forOrg(ORG_B).bankTransaction.create({
      data: {
        importId: (statementB as { id: string }).id,
        valueDate: DAY,
        amountCents: CREDIT_CENTS,
        label: "VIR B",
        fingerprint: "fp-bank-iso-b",
      } as never,
    });
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("anti faux-vert : forOrg(org-A) voit ses propres relevés et crédits (>0) — orgId pas fantôme", async () => {
    const imports = await forOrg(ORG_A).bankStatementImport.findMany();
    const credits = await forOrg(ORG_A).bankTransaction.findMany();
    expect(imports.length).toBeGreaterThan(0);
    expect(credits.length).toBeGreaterThan(0);
    expect(imports.every((row) => row.orgId === ORG_A)).toBe(true);
    expect(credits.every((row) => row.orgId === ORG_A)).toBe(true);
  });

  it("contrôle positif : forOrg(org-B) voit les siens (le filtre ne cache pas TOUT)", async () => {
    const credits = await forOrg(ORG_B).bankTransaction.findMany();
    expect(credits.length).toBeGreaterThan(0);
    expect(credits.every((row) => row.orgId === ORG_B)).toBe(true);
  });

  it("Org B ne lit JAMAIS un relevé ni un crédit d'Org A (findMany et findFirst ciblé)", async () => {
    const imports = await forOrg(ORG_B).bankStatementImport.findMany();
    const credits = await forOrg(ORG_B).bankTransaction.findMany();
    expect(imports.some((row) => row.id === importAId)).toBe(false);
    expect(credits.some((row) => row.id === creditAId)).toBe(false);
    expect(await forOrg(ORG_B).bankTransaction.findFirst({ where: { id: creditAId } })).toBeNull();
    expect(await forOrg(ORG_B).bankStatementImport.findFirst({ where: { id: importAId } })).toBeNull();
  });

  it("Org B ne modifie PAS un relevé ni un crédit d'Org A (updateMany affecte 0 ligne)", async () => {
    const credit = await forOrg(ORG_B).bankTransaction.updateMany({
      where: { id: creditAId },
      data: { status: "IGNORED" },
    });
    const statement = await forOrg(ORG_B).bankStatementImport.updateMany({
      where: { id: importAId },
      data: { creditCount: 99 },
    });
    expect(credit.count).toBe(0);
    expect(statement.count).toBe(0);
    const stillA = await basePrisma.bankTransaction.findUniqueOrThrow({ where: { id: creditAId } });
    expect(stillA.status).toBe("UNMATCHED");
  });

  it("Org B ne supprime PAS un crédit ni un relevé d'Org A (deleteMany affecte 0 ligne)", async () => {
    const credit = await forOrg(ORG_B).bankTransaction.deleteMany({ where: { id: creditAId } });
    const statement = await forOrg(ORG_B).bankStatementImport.deleteMany({ where: { id: importAId } });
    expect(credit.count).toBe(0);
    expect(statement.count).toBe(0);
    expect(await basePrisma.bankTransaction.count({ where: { id: creditAId } })).toBe(1);
    expect(await basePrisma.bankStatementImport.count({ where: { id: importAId } })).toBe(1);
  });

  it("forOrg(B) écrit toujours pour B, même quand les données nomment A (create et createMany)", async () => {
    const statement = await forOrg(ORG_B).bankStatementImport.create({
      data: { orgId: ORG_A, format: "OFX", periodTo: DAY, creditCount: 1, createdById: USER_ID } as never,
    });
    expect((statement as { orgId: string }).orgId).toBe(ORG_B);

    const inserted = await forOrg(ORG_B).bankTransaction.createMany({
      data: [
        {
          orgId: ORG_A,
          importId: (statement as { id: string }).id,
          valueDate: DAY,
          amountCents: CREDIT_CENTS,
          label: "VIR FORGE",
          fingerprint: "fp-bank-iso-forge",
        },
      ] as never,
    });
    expect(inserted.count).toBe(1);
    const stored = await basePrisma.bankTransaction.findFirstOrThrow({ where: { fingerprint: "fp-bank-iso-forge" } });
    expect(stored.orgId).toBe(ORG_B);
    expect(await basePrisma.bankTransaction.count({ where: { orgId: ORG_A, label: "VIR FORGE" } })).toBe(0);
  });
});
