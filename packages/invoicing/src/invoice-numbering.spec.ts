import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { formatInvoiceNumber, allocateNextNumber } from "./invoice-numbering";

// ============================================================================
// Tests unitaires purs du formateur de numéro légal (INV-04). Zéro I/O.
// Le format FR est FA-YYYY-NNNN (factures) / AV-YYYY-NNNN (avoirs), séquence sur 4 chiffres zero-paddée.
// ============================================================================
describe("formatInvoiceNumber (pure)", () => {
  it("formate une facture FA avec padding 4 chiffres", () => {
    expect(formatInvoiceNumber("FA", 2026, 1)).toBe("FA-2026-0001");
  });

  it("formate un avoir AV avec padding 4 chiffres", () => {
    expect(formatInvoiceNumber("AV", 2026, 42)).toBe("AV-2026-0042");
  });

  it("ne tronque pas les numéros >= 10000 (padding minimum, pas maximum)", () => {
    expect(formatInvoiceNumber("FA", 2026, 12345)).toBe("FA-2026-12345");
  });
});

// ============================================================================
// Test d'INTÉGRATION de l'allocateur gapless (INV-04) — real Postgres via Testcontainers, AUCUN mock.
// Prouve les invariants légaux critiques (menaces T-02-05/06/07) :
//   - CONCURRENCE (T-02-05) : 10 allocations parallèles -> 10 entiers séquentiels distincts [1..10]
//     (sérialisées par SELECT ... FOR UPDATE) ;
//   - ROLLBACK-SAFE (T-02-06) : une transaction qui alloue puis rollback relâche le numéro -> le suivant
//     est N+1, PAS N+2 (aucun trou dans la séquence chronologique légale) ;
//   - ISOLATION DES SÉRIES : FA et AV avancent sur des compteurs indépendants (@@unique[orgId,year,series]) ;
//   - ISOLATION CROSS-ORG (T-02-07) : le compteur d'org B est indépendant de celui d'org A (orgId explicite
//     dans le WHERE raw — forOrg NE scope pas $queryRaw/$executeRaw, Pitfall 2).
// Le schéma est poussé sur le Postgres réel AVANT les assertions. DATABASE_URL est fixé sur l'URI du
// conteneur AVANT l'import dynamique de @kessel/db (le client Prisma lit l'URL à la construction du module).
// ============================================================================

const here = dirname(fileURLToPath(import.meta.url)); // packages/invoicing/src
const dbPackageDir = resolve(here, "../../shared/db"); // packages/shared/db

const YEAR = 2026;

type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;

describe("allocateNextNumber: gapless sous concurrence + rollback-safe + isolation (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let orgSeq = 0;

  // Chaque test utilise une org distincte (compatibilité --maxWorkers=3, zéro état partagé entre tests).
  async function freshOrg(label: string): Promise<string> {
    const id = `org-numbering-${label}-${++orgSeq}`;
    await basePrisma.organization.create({
      data: { id, name: `Org ${label}`, slug: `${id}` },
    });
    return id;
  }

  beforeAll(async () => {
    pg = await startPostgres();

    // [BLOCKING] push du schéma sur le Postgres réel (crée Organization + InvoiceCounter + FK + enum).
    // Bin Prisma invoqué via `node <bin>` (cross-platform ; évite spawnSync npx.cmd EINVAL Windows).
    const require = createRequire(import.meta.url);
    const prismaBin = resolve(dirname(require.resolve("prisma/package.json")), "build", "index.js");
    const schemaPath = resolve(dbPackageDir, "prisma", "schema.prisma");
    execFileSync(
      process.execPath,
      [prismaBin, "db", "push", "--schema", schemaPath, "--url", pg.uri, "--accept-data-loss"],
      { cwd: dbPackageDir, env: { ...process.env, DATABASE_URL: pg.uri }, stdio: "inherit" },
    );

    // Fixer DATABASE_URL AVANT d'importer le client Prisma (instanciation paresseuse via dynamic import).
    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, closeDb } = await import("@kessel/db"));
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("10 allocations parallèles renvoient exactement les entiers séquentiels [1..10] (FOR UPDATE)", async () => {
    const orgId = await freshOrg("concurrency");

    // Promise.all : 10 transactions indépendantes racent sur la MÊME ligne compteur (orgId, 2026, FA).
    // FOR UPDATE les sérialise -> aucun doublon, aucun trou.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"), {
          timeout: 20_000,
          maxWait: 20_000,
        }),
      ),
    );

    // Triés, les 10 numéros DOIVENT être [1,2,...,10] : distincts ET séquentiels sans trou.
    expect([...results].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(results).size).toBe(10); // aucun doublon
  });

  it("rollback relâche le numéro : le suivant est N+1, PAS N+2 (aucun trou)", async () => {
    const orgId = await freshOrg("rollback");

    // (a) allocation committée -> N = 1, compteur last=1.
    const first = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"));
    expect(first).toBe(1);

    // (b) allocation DANS une transaction qui throw -> rollback. L'allocateur renvoie 2 en interne,
    //     mais l'UPDATE du compteur est annulé (last reste 1) : le numéro 2 est "relâché".
    await expect(
      basePrisma.$transaction(async (tx) => {
        const doomed = await allocateNextNumber(tx, orgId, YEAR, "FA");
        expect(doomed).toBe(2); // alloué en interne...
        throw new Error("boom: émission avortée"); // ...puis rollback
      }),
    ).rejects.toThrow("boom");

    // (c) allocation committée suivante -> DOIT renvoyer 2 (= N+1 où N=1), PAS 3 (N+2).
    //     C'est la preuve gapless : le rollback n'a laissé aucun trou dans la séquence légale.
    const third = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"));
    expect(third).toBe(2); // N+1, jamais N+2
  });

  it("séries FA et AV sont indépendantes (compteurs séparés par [orgId, year, series])", async () => {
    const orgId = await freshOrg("series");

    // 3 allocations FA -> 1,2,3 ; puis 2 allocations AV -> 1,2 (série AV vierge, indépendante de FA).
    const fa1 = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"));
    const fa2 = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"));
    const fa3 = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "FA"));
    const av1 = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "AV"));
    const av2 = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgId, YEAR, "AV"));

    expect([fa1, fa2, fa3]).toEqual([1, 2, 3]);
    expect([av1, av2]).toEqual([1, 2]); // AV n'hérite PAS de l'avancement de FA

    // Preuve au niveau du compteur : deux lignes distinctes, last=3 (FA) et last=2 (AV).
    const faCounter = await basePrisma.invoiceCounter.findUnique({
      where: { orgId_year_series: { orgId, year: YEAR, series: "FA" } },
    });
    const avCounter = await basePrisma.invoiceCounter.findUnique({
      where: { orgId_year_series: { orgId, year: YEAR, series: "AV" } },
    });
    expect(faCounter?.last).toBe(3);
    expect(avCounter?.last).toBe(2);
  });

  it("cross-org : le compteur d'org B est indépendant de celui d'org A (orgId explicite dans le WHERE raw)", async () => {
    const orgA = await freshOrg("cross-A");
    const orgB = await freshOrg("cross-B");

    // Org A atteint 5.
    let lastA = 0;
    for (let i = 0; i < 5; i++) {
      lastA = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgA, YEAR, "FA"));
    }
    expect(lastA).toBe(5);

    // La première allocation d'org B DOIT renvoyer 1 (compteur vierge) — org A n'a jamais fuité vers B.
    const firstB = await basePrisma.$transaction((tx) => allocateNextNumber(tx, orgB, YEAR, "FA"));
    expect(firstB).toBe(1);
  });
});
