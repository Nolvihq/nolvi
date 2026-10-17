import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'INTÉGRATION du CA mensuel (PROFIT-02, D-07/D-08/D-09) — Postgres RÉEL via Testcontainers, AUCUN mock.
// Prouve :
//   - frontières de mois Europe/Paris (été CEST et hiver CET) : 4 cas à la minute près ;
//   - deux séries HT : facturé (mois d'émission, avoirs négatifs dans leur propre mois) et
//     encaissé (mois de paidAt, factures uniquement) ;
//   - mois vides à "0.00", mois négatif, brouillons et hors-fenêtre ignorés, totaux serveur, flag partial ;
//   - ISOLATION cross-org avec anti faux-vert (ORG_A a des données non nulles).

const here = dirname(fileURLToPath(import.meta.url)); // apps/api/src/profitability
const dbPackageDir = resolve(here, "../../../../packages/shared/db");

const ORG_A = "org-revenue-A";
const ORG_B = "org-revenue-B";
const ORG_NEG = "org-revenue-neg";
const ORG_ZERO = "org-revenue-zero";

type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type ServiceCtor = typeof import("./revenue-read.service").RevenueReadService;

interface InvoiceOpts {
  docType?: "INVOICE" | "CREDIT_NOTE";
  series?: "FA" | "AV";
  status: "DRAFT" | "ISSUED" | "PAID";
  htTotal: string;
  issuedAt: string | null;
  paidAt?: string;
  correctedInvoiceId?: string;
}

describe("RevenueReadService: CA mensuel HT en Europe/Paris (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let service: InstanceType<ServiceCtor>;
  let seq = 0;
  let marchInvoiceId: string;

  async function addInvoice(orgId: string, o: InvoiceOpts): Promise<string> {
    const n = ++seq;
    const isDraft = o.status === "DRAFT";
    const series = o.series ?? "FA";
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        docType: o.docType ?? "INVOICE",
        series,
        status: o.status,
        invoiceNumber: isDraft ? null : `${series}-2026-${String(n).padStart(4, "0")}`,
        issuedAt: o.issuedAt === null ? null : new Date(o.issuedAt),
        paidAt: o.paidAt === undefined ? null : new Date(o.paidAt),
        htTotal: o.htTotal,
        vatTotal: "0.00",
        ttcTotal: o.htTotal,
        correctedInvoiceId: o.correctedInvoiceId ?? null,
      },
    });
    return inv.id;
  }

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
    ({ basePrisma, closeDb } = await import("@kessel/db"));
    const { RevenueReadService } = await import("./revenue-read.service");
    service = new RevenueReadService();

    for (const [id, s] of [
      [ORG_A, "a"],
      [ORG_B, "b"],
      [ORG_NEG, "neg"],
      [ORG_ZERO, "zero"],
    ]) {
      await basePrisma.organization.create({ data: { id, name: id, slug: `org-revenue-${s}` } });
    }

    // Frontières Paris. Été (CEST = UTC+2) : 21:30Z = 23:30 le 31/03 -> mars ; 22:30Z = 00:30 le 01/04 -> avril.
    marchInvoiceId = await addInvoice(ORG_A, { status: "ISSUED", htTotal: "1000.00", issuedAt: "2026-03-31T21:30:00Z" });
    await addInvoice(ORG_A, { status: "ISSUED", htTotal: "500.00", issuedAt: "2026-03-31T22:30:00Z" });
    // Hiver (CET = UTC+1) : 23:30Z = 00:30 le 01/02 -> février ; 22:30Z = 23:30 le 31/01 -> janvier.
    await addInvoice(ORG_A, { status: "ISSUED", htTotal: "200.00", issuedAt: "2026-01-31T23:30:00Z" });
    await addInvoice(ORG_A, { status: "ISSUED", htTotal: "50.00", issuedAt: "2026-01-31T22:30:00Z" });

    // Émise en janvier, encaissée en février.
    await addInvoice(ORG_A, {
      status: "PAID",
      htTotal: "800.00",
      issuedAt: "2026-01-15T10:00:00Z",
      paidAt: "2026-02-10T10:00:00Z",
    });
    // Avoir émis en avril sur la facture de mars : réduit avril, jamais mars (D-09).
    await addInvoice(ORG_A, {
      docType: "CREDIT_NOTE",
      series: "AV",
      status: "ISSUED",
      htTotal: "-300.00",
      issuedAt: "2026-04-15T10:00:00Z",
      correctedInvoiceId: marchInvoiceId,
    });
    // Ignorés : brouillon, hors fenêtre.
    await addInvoice(ORG_A, { status: "DRAFT", htTotal: "9999.00", issuedAt: null });
    await addInvoice(ORG_A, { status: "ISSUED", htTotal: "7777.00", issuedAt: "2025-12-15T10:00:00Z" });

    // Org B : données non nulles, ne doivent jamais apparaître chez A.
    await addInvoice(ORG_B, { status: "ISSUED", htTotal: "4242.00", issuedAt: "2026-03-10T10:00:00Z" });
    await addInvoice(ORG_B, {
      status: "PAID",
      htTotal: "4242.00",
      issuedAt: "2026-03-10T10:00:00Z",
      paidAt: "2026-03-20T10:00:00Z",
    });

    // Mois négatif : avoirs > factures.
    await addInvoice(ORG_NEG, { status: "ISSUED", htTotal: "100.00", issuedAt: "2026-05-05T10:00:00Z" });
    await addInvoice(ORG_NEG, {
      docType: "CREDIT_NOTE",
      series: "AV",
      status: "ISSUED",
      htTotal: "-250.00",
      issuedAt: "2026-05-20T10:00:00Z",
    });

    // Facture et avoir du même mois qui s'annulent (net 0.00) : l'activité existe malgré un total nul.
    const cancelledId = await addInvoice(ORG_ZERO, { status: "ISSUED", htTotal: "1000.00", issuedAt: "2026-06-05T10:00:00Z" });
    await addInvoice(ORG_ZERO, {
      docType: "CREDIT_NOTE",
      series: "AV",
      status: "ISSUED",
      htTotal: "-1000.00",
      issuedAt: "2026-06-20T10:00:00Z",
      correctedInvoiceId: cancelledId,
    });
  }, 120_000);

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  const WINDOW = { from: "2026-01-01", to: "2026-04-30" };

  it("une ligne par mois de la fenêtre, chronologique, sans partial sur des mois entiers", async () => {
    const dto = await service.getRevenue(ORG_A, WINDOW);
    expect(dto.from).toBe("2026-01-01");
    expect(dto.to).toBe("2026-04-30");
    expect(dto.points.map((p) => p.month)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04"]);
    expect(dto.points.every((p) => p.partial === false)).toBe(true);
  });

  it("frontière Paris été : 31/03 23:30 -> mars, 01/04 00:30 -> avril", async () => {
    const { points } = await service.getRevenue(ORG_A, WINDOW);
    const march = points.find((p) => p.month === "2026-03");
    const april = points.find((p) => p.month === "2026-04");
    expect(march?.invoiced).toBe("1000.00");
    // avril = 500 (00:30 Paris) - 300 (avoir émis en avril)
    expect(april?.invoiced).toBe("200.00");
  });

  it("frontière Paris hiver : 01/02 00:30 -> février, 31/01 23:30 -> janvier", async () => {
    const { points } = await service.getRevenue(ORG_A, WINDOW);
    // janvier = 50 (31/01 23:30 Paris) + 800 (payée, émise en janvier)
    expect(points.find((p) => p.month === "2026-01")?.invoiced).toBe("850.00");
    expect(points.find((p) => p.month === "2026-02")?.invoiced).toBe("200.00");
  });

  it("encaissé : mois de paidAt, factures PAID uniquement, avoirs exclus", async () => {
    const { points } = await service.getRevenue(ORG_A, WINDOW);
    expect(points.map((p) => p.collected)).toEqual(["0.00", "800.00", "0.00", "0.00"]);
  });

  it("l'avoir réduit son mois d'émission sans toucher le mois de la facture d'origine (D-09)", async () => {
    const { points } = await service.getRevenue(ORG_A, WINDOW);
    expect(points.find((p) => p.month === "2026-03")?.invoiced).toBe("1000.00");
    expect(points.find((p) => p.month === "2026-04")?.invoiced).toBe("200.00");
  });

  it("totaux = somme décimale des points, brouillon et hors-fenêtre ignorés", async () => {
    const dto = await service.getRevenue(ORG_A, WINDOW);
    // 850 + 200 + 1000 + 200
    expect(dto.totals).toEqual({ invoiced: "2250.00", collected: "800.00" });
  });

  it("mois sans donnée -> 0.00 sur les deux séries (fenêtre étendue à juin)", async () => {
    const { points } = await service.getRevenue(ORG_A, { from: "2026-01-01", to: "2026-06-30" });
    expect(points).toHaveLength(6);
    expect(points[4]).toMatchObject({ month: "2026-05", invoiced: "0.00", collected: "0.00" });
    expect(points[5]).toMatchObject({ month: "2026-06", invoiced: "0.00", collected: "0.00" });
  });

  it("un mois peut être négatif", async () => {
    const dto = await service.getRevenue(ORG_NEG, { from: "2026-05-01", to: "2026-05-31" });
    expect(dto.points).toEqual([{ month: "2026-05", invoiced: "-150.00", collected: "0.00", partial: false }]);
    expect(dto.totals.invoiced).toBe("-150.00");
  });

  it("mois de bord tronqués par la fenêtre -> partial", async () => {
    const { points } = await service.getRevenue(ORG_A, { from: "2026-01-15", to: "2026-04-10" });
    expect(points.map((p) => p.partial)).toEqual([true, false, false, true]);
  });

  it("fenêtre sur un seul mois partiel -> une seule ligne partial", async () => {
    const { points } = await service.getRevenue(ORG_A, { from: "2026-03-31", to: "2026-04-01" });
    expect(points.map((p) => [p.month, p.partial])).toEqual([
      ["2026-03", true],
      ["2026-04", true],
    ]);
  });

  it("ISOLATION : les factures de ORG_B n'apparaissent jamais chez ORG_A (et réciproquement)", async () => {
    const a = await service.getRevenue(ORG_A, WINDOW);
    expect(a.totals.invoiced).not.toBe("0.00"); // anti faux-vert : A a des données
    expect(a.points.some((p) => p.invoiced.includes("4242") || p.collected.includes("4242"))).toBe(false);

    const b = await service.getRevenue(ORG_B, WINDOW);
    expect(b.points.find((p) => p.month === "2026-03")).toMatchObject({ invoiced: "8484.00", collected: "4242.00" });
    expect(b.totals).toEqual({ invoiced: "8484.00", collected: "4242.00" });
  });

  it("organisation inconnue -> série continue de zéros, hasActivity false", async () => {
    const dto = await service.getRevenue("org-revenue-none", WINDOW);
    expect(dto.points).toHaveLength(4);
    expect(dto.totals).toEqual({ invoiced: "0.00", collected: "0.00" });
    expect(dto.hasActivity).toBe(false);
  });

  it("hasActivity true quand des documents existent, false si la fenêtre n'en contient aucun", async () => {
    expect((await service.getRevenue(ORG_A, WINDOW)).hasActivity).toBe(true);
    // ORG_A a des factures, mais aucune en juillet-août : fenêtre sans activité.
    expect((await service.getRevenue(ORG_A, { from: "2026-07-01", to: "2026-08-31" })).hasActivity).toBe(false);
  });

  it("facture + avoir du même mois qui s'annulent : totaux 0.00 mais hasActivity true (pas d'état vide)", async () => {
    const dto = await service.getRevenue(ORG_ZERO, { from: "2026-06-01", to: "2026-06-30" });
    expect(dto.points).toEqual([{ month: "2026-06", invoiced: "0.00", collected: "0.00", partial: false }]);
    expect(dto.totals).toEqual({ invoiced: "0.00", collected: "0.00" });
    expect(dto.hasActivity).toBe(true);
  });
});
