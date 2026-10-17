import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";

// Test d'INTÉGRATION du read-model de rentabilité projet (PROFIT-01, D-03..D-06) — Postgres RÉEL via
// Testcontainers, AUCUN mock. Prouve :
//   - montants exacts et FAN-OUT sûr (3 saisies x 3 factures ne multiplient aucune somme) ;
//   - REJECTED exclu (D-04), avoirs nets (D-05), brouillons exclus, facture libre sans effet ;
//   - coût partiel -> coût et marges null + minutes sans coût (D-06), jamais 0 ;
//   - ISOLATION cross-org avec anti faux-vert ;
//   - UNE seule requête SQL (compteur réel) et < 200 ms sur 20 projets x 200 saisies.

const here = dirname(fileURLToPath(import.meta.url)); // apps/api/src/profitability
const dbPackageDir = resolve(here, "../../../../packages/shared/db");

const ORG_A = "org-profit-A";
const ORG_B = "org-profit-B";
const ORG_EMPTY = "org-profit-empty";
const ORG_PERF = "org-profit-perf";

const PERF_PROJECTS = 20;
const PERF_ENTRIES_PER_PROJECT = 200;
const PERF_MAX_MS = 200;
const PERF_RUNS = 3;

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type Db = typeof import("@kessel/db").db;
type ServiceCtor = typeof import("./profitability-read.service").ProfitabilityReadService;

interface EntryOpts {
  minutes: number;
  costRate: string | null;
  billable?: boolean;
  status?: "DRAFT" | "SUBMITTED" | "APPROVED" | "REJECTED";
  hourlyRate?: string;
}

interface InvoiceOpts {
  projectId: string | null;
  docType?: "INVOICE" | "CREDIT_NOTE";
  series?: "FA" | "AV";
  status: "DRAFT" | "ISSUED" | "PAID";
  number: string | null;
  htTotal: string;
  correctedInvoiceId?: string;
}

describe("ProfitabilityReadService: rentabilité par projet en une requête (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let db: Db;
  let service: InstanceType<ServiceCtor>;

  let p1: string;
  let p2: string;
  let p3: string;
  let p4: string;
  let pB: string;
  let slug = 0;

  async function seedProject(orgId: string, budgetSnapshot: Record<string, unknown>): Promise<string> {
    const n = ++slug;
    const contact = await forOrg(orgId).contact.create({
      data: { name: `Client ${n}`, email: `c-${n}@profit.test` } as never,
    });
    const deal = await forOrg(orgId).deal.create({
      data: { title: `Deal ${n}`, contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: `Proposition ${n}`,
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: `Project ${n}`,
        budgetSnapshot,
        hourlyRate: "100.00",
      } as never,
    });
    return (project as { id: string }).id;
  }

  async function addEntry(orgId: string, projectId: string, o: EntryOpts): Promise<void> {
    await forOrg(orgId).timeEntry.create({
      data: {
        projectId,
        userId: "user-seed",
        date: new Date("2026-07-02"),
        durationMinutes: o.minutes,
        description: "seed",
        billable: o.billable ?? true,
        hourlyRate: o.hourlyRate ?? "100.00",
        costRate: o.costRate,
        status: o.status ?? "APPROVED",
      } as never,
    });
  }

  async function addInvoice(orgId: string, o: InvoiceOpts): Promise<string> {
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        projectId: o.projectId,
        docType: o.docType ?? "INVOICE",
        series: o.series ?? "FA",
        status: o.status,
        invoiceNumber: o.number,
        issuedAt: o.status === "DRAFT" ? null : new Date("2026-07-10"),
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
    ({ forOrg, basePrisma, closeDb, db } = await import("@kessel/db"));
    const { ProfitabilityReadService } = await import("./profitability-read.service");
    service = new ProfitabilityReadService();

    for (const [id, s] of [
      [ORG_A, "a"],
      [ORG_B, "b"],
      [ORG_PERF, "perf"],
    ]) {
      await basePrisma.organization.create({ data: { id, name: id, slug: `org-profit-${s}` } });
    }

    // P1 : budget 10000, 3 saisies (une REJECTED) x 4 factures dont un avoir et un brouillon (fan-out).
    p1 = await seedProject(ORG_A, { total: "10000.00" });
    await addEntry(ORG_A, p1, { minutes: 120, costRate: "50.00", status: "APPROVED" });
    await addEntry(ORG_A, p1, { minutes: 60, costRate: "50.00", billable: false, status: "DRAFT" });
    await addEntry(ORG_A, p1, { minutes: 30, costRate: "50.00", status: "REJECTED" });
    const fa1 = await addInvoice(ORG_A, { projectId: p1, status: "ISSUED", number: "FA-2026-0001", htTotal: "3000.00" });
    await addInvoice(ORG_A, { projectId: p1, status: "PAID", number: "FA-2026-0002", htTotal: "2000.00" });
    await addInvoice(ORG_A, {
      projectId: p1,
      docType: "CREDIT_NOTE",
      series: "AV",
      status: "ISSUED",
      number: "AV-2026-0001",
      htTotal: "-500.00",
      correctedInvoiceId: fa1,
    });
    await addInvoice(ORG_A, { projectId: p1, status: "DRAFT", number: null, htTotal: "9999.00" });

    // P2 : une saisie avec coût, une sans (coût partiel).
    p2 = await seedProject(ORG_A, { total: "5000.00" });
    await addEntry(ORG_A, p2, { minutes: 60, costRate: "40.00" });
    await addEntry(ORG_A, p2, { minutes: 120, costRate: null });

    // P3 : ni saisie ni facture.
    p3 = await seedProject(ORG_A, { total: "2000.00" });

    // P4 : budgetSnapshot sans `total`.
    p4 = await seedProject(ORG_A, {});
    await addEntry(ORG_A, p4, { minutes: 60, costRate: "30.00" });

    // Facture libre (projectId null) : ne change aucun projet.
    await addInvoice(ORG_A, { projectId: null, status: "ISSUED", number: "FA-2026-0900", htTotal: "700.00" });

    // Org B : son propre projet, jamais visible depuis A.
    pB = await seedProject(ORG_B, { total: "1000.00" });
    await addEntry(ORG_B, pB, { minutes: 60, costRate: "10.00" });
    await addInvoice(ORG_B, { projectId: pB, status: "ISSUED", number: "FA-2026-0001", htTotal: "800.00" });

    // Perf : 20 projets x 200 saisies dans une org dédiée (n'influence pas les assertions de ORG_A).
    for (let k = 0; k < PERF_PROJECTS; k++) {
      const pid = await seedProject(ORG_PERF, { total: "10000.00" });
      await basePrisma.timeEntry.createMany({
        data: Array.from({ length: PERF_ENTRIES_PER_PROJECT }, (_, e) => ({
          orgId: ORG_PERF,
          projectId: pid,
          userId: "user-perf",
          date: new Date("2026-07-02"),
          durationMinutes: 30 + (e % 5),
          description: "perf",
          billable: true,
          hourlyRate: "100.00",
          costRate: e % 7 === 0 ? null : "50.00",
          status: "APPROVED" as const,
        })),
      });
      await addInvoice(ORG_PERF, {
        projectId: pid,
        status: "ISSUED",
        number: `FA-2026-${String(k + 1).padStart(4, "0")}`,
        htTotal: "1000.00",
      });
    }
  }, 120_000);

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  it("P1 : montants exacts, REJECTED exclu, avoir net, brouillon exclu, sans fan-out", async () => {
    const dto = await service.getProject(ORG_A, p1);
    expect(dto).not.toBeNull();
    expect(dto).toMatchObject({
      projectId: p1,
      budgeted: "10000.00",
      minutes: 180,
      uncostedMinutes: 0,
      cost: "150.00",
      timeValue: "300.00",
      invoiced: "4500.00",
      marginPlanned: "9850.00",
      marginRealized: "4350.00",
    });
    expect(dto!.marginPlannedPct).toBe("98.5");
    expect(dto!.marginRealizedPct).toBe("96.7");
  });

  it("P2 : coût partiel -> coût et marges null, minutes sans coût comptées, timeValue calculée", async () => {
    const dto = await service.getProject(ORG_A, p2);
    expect(dto).toMatchObject({
      minutes: 180,
      uncostedMinutes: 120,
      cost: null,
      marginPlanned: null,
      marginPlannedPct: null,
      marginRealized: null,
      marginRealizedPct: null,
      timeValue: "300.00",
    });
  });

  it("P3 : projet sans saisie apparaît avec des montants à zéro mais coût et marges null (pas de marge fictive)", async () => {
    const list = await service.listProjects(ORG_A);
    const dto = list.find((p) => p.projectId === p3);
    expect(dto).toBeDefined();
    expect(dto).toMatchObject({
      minutes: 0,
      uncostedMinutes: 0,
      cost: null, // aucune saisie : coût inconnu, jamais 0 (D-06)
      invoiced: "0.00",
      timeValue: "0.00",
      marginPlanned: null,
      marginPlannedPct: null,
      marginRealized: null,
      marginRealizedPct: null,
    });
  });

  it("budgetSnapshot sans total -> budgeted et marge prévue null", async () => {
    const dto = await service.getProject(ORG_A, p4);
    expect(dto!.budgeted).toBeNull();
    expect(dto!.marginPlanned).toBeNull();
    expect(dto!.marginPlannedPct).toBeNull();
    expect(dto!.cost).toBe("30.00");
  });

  it("la facture libre (projectId null) ne change le facturé d'aucun projet", async () => {
    const list = await service.listProjects(ORG_A);
    const invoicedTotal = list.reduce((acc, p) => acc + Number(p.invoiced), 0);
    expect(invoicedTotal).toBe(4500); // 700 de la facture libre exclus
  });

  it("tous les montants sont des string, jamais des number", async () => {
    const list = await service.listProjects(ORG_A);
    for (const p of list) {
      expect(typeof p.timeValue).toBe("string");
      expect(typeof p.invoiced).toBe("string");
      if (p.cost !== null) expect(typeof p.cost).toBe("string");
      if (p.budgeted !== null) expect(typeof p.budgeted).toBe("string");
      expect(typeof p.minutes).toBe("number");
    }
  });

  it("ISOLATION cross-org : la liste de B ne contient aucun projet de A (anti faux-vert)", async () => {
    const listA = await service.listProjects(ORG_A);
    expect(listA.length).toBe(4);
    const listB = await service.listProjects(ORG_B);
    expect(listB.map((p) => p.projectId)).toEqual([pB]);
    expect(listB[0]).toMatchObject({ minutes: 60, cost: "10.00", invoiced: "800.00" });
    expect(listA.some((p) => p.projectId === pB)).toBe(false);
  });

  it("org sans projet -> []", async () => {
    expect(await service.listProjects(ORG_EMPTY)).toEqual([]);
  });

  it("getProject : null pour un projet d'une autre org ou inexistant", async () => {
    expect(await service.getProject(ORG_A, p1)).not.toBeNull();
    expect(await service.getProject(ORG_B, p1)).toBeNull();
    expect(await service.getProject(ORG_A, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("anti-N+1 : listProjects et getProject n'émettent qu'UNE requête", async () => {
    const spy = vi.spyOn(db.getExecutor(), "executeQuery");
    try {
      await service.listProjects(ORG_PERF);
      expect(spy.mock.calls.length).toBeGreaterThan(0); // le compteur compte bien (anti faux-vert)
      expect(spy.mock.calls.length).toBe(1);

      spy.mockClear();
      await service.getProject(ORG_A, p1);
      expect(spy.mock.calls.length).toBeGreaterThan(0);
      expect(spy.mock.calls.length).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("perf : 20 projets x 200 saisies, médiane de 3 appels < 200 ms", async () => {
    const list = await service.listProjects(ORG_PERF); // warm-up
    expect(list.length).toBe(PERF_PROJECTS);
    expect(list.every((p) => p.minutes > 0)).toBe(true);

    const durations: number[] = [];
    for (let r = 0; r < PERF_RUNS; r++) {
      const start = performance.now();
      await service.listProjects(ORG_PERF);
      durations.push(performance.now() - start);
    }
    durations.sort((a, b) => a - b);
    expect(durations[Math.floor(PERF_RUNS / 2)]).toBeLessThan(PERF_MAX_MS);
  });
});
