import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startPostgres } from "../../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../../tests/setup/migrations";

// Test d'INTÉGRATION du CA mensuel (PROFIT-02, D-07/D-08/D-09) — Postgres RÉEL via Testcontainers, AUCUN mock.
// Prouve :
//   - frontières de mois Europe/Paris (été CEST et hiver CET) : 4 cas à la minute près ;
//   - deux séries HT : facturé (mois d'émission, avoirs négatifs dans leur propre mois) et
//     encaissé (mois de paidAt, factures uniquement) ;
//   - mois vides à "0.00", mois négatif, brouillons et hors-fenêtre ignorés, totaux serveur, flag partial ;
//   - ISOLATION cross-org avec anti faux-vert (ORG_A a des données non nulles).


const ORG_A = "org-revenue-A";
const ORG_B = "org-revenue-B";
const ORG_NEG = "org-revenue-neg";
const ORG_ZERO = "org-revenue-zero";
const ORG_SEQ = "org-revenue-seq";
const ORG_LEG = "org-revenue-leg";
const ORG_LEG_B = "org-revenue-legb";
const ORG_DRAFT = "org-revenue-draft";
const ORG_ADD = "org-revenue-add";

type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type ForOrg = typeof import("@kessel/db").forOrg;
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
  let forOrg: ForOrg;
  let closeDb: CloseDb;
  let service: InstanceType<ServiceCtor>;
  let seq = 0;
  let marchInvoiceId: string;
  let draftDepositInvoiceId: string;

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

  async function addProject(orgId: string, budgetSnapshot: Record<string, unknown>): Promise<string> {
    const n = ++seq;
    const contact = await forOrg(orgId).contact.create({ data: { name: `Client ${n}`, email: `c-${n}@rev.test` } as never });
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

  interface PaymentOpts {
    projectId?: string | null;
    kind?: "DEPOSIT" | "BALANCE";
    status?: "PENDING" | "PAID";
    amountCents: number;
    paidAt: string | null;
    legacy: boolean;
  }

  async function addPayment(orgId: string, o: PaymentOpts): Promise<string> {
    const n = ++seq;
    const payment = await basePrisma.payment.create({
      data: {
        orgId,
        projectId: o.projectId ?? null,
        stripePaymentIntentId: `pi_rev_${n}`,
        kind: o.kind ?? "DEPOSIT",
        status: o.status ?? "PAID",
        amountCents: o.amountCents,
        paidAt: o.paidAt === null ? null : new Date(o.paidAt),
        legacyUninvoiced: o.legacy,
      },
    });
    return payment.id;
  }

  interface LineOpts {
    sourceType: "BUDGET" | "DEPOSIT" | "FREE";
    quantity: string;
    unitPrice: string;
    depositPaymentId?: string;
    depositInvoiceId?: string;
  }

  async function addLine(invoiceId: string, o: LineOpts): Promise<void> {
    await basePrisma.invoiceLine.create({
      data: {
        invoiceId,
        sourceType: o.sourceType,
        description: "ligne",
        quantity: o.quantity,
        unitPrice: o.unitPrice,
        vatRate: "0.2000",
        position: ++seq,
        depositPaymentId: o.depositPaymentId ?? null,
        depositInvoiceId: o.depositInvoiceId ?? null,
      },
    });
  }

  interface DepositInvoiceOpts {
    status: "DRAFT" | "ISSUED" | "PAID";
    htTotal: string;
    issuedAt: string | null;
    paidAt: string | null;
    collectedAt: string;
  }

  // Facture d'acompte : son Payment (non historique) porte le lien, ses lignes portent le HT.
  async function addDepositInvoice(orgId: string, o: DepositInvoiceOpts): Promise<string> {
    const paymentId = await addPayment(orgId, { amountCents: 120000, paidAt: o.collectedAt, legacy: false });
    const n = ++seq;
    const isDraft = o.status === "DRAFT";
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        docType: "INVOICE",
        series: "FA",
        status: o.status,
        invoiceNumber: isDraft ? null : `FA-2026-${String(n).padStart(4, "0")}`,
        issuedAt: o.issuedAt === null ? null : new Date(o.issuedAt),
        paidAt: o.paidAt === null ? null : new Date(o.paidAt),
        htTotal: isDraft ? null : o.htTotal,
        vatTotal: "0.00",
        ttcTotal: isDraft ? null : o.htTotal,
        depositPaymentId: paymentId,
        depositSnapshot: { collectedAt: o.collectedAt, collectedCents: 120000, gapCents: 0 },
      },
    });
    await addLine(inv.id, { sourceType: "DEPOSIT", quantity: "1", unitPrice: o.htTotal });
    return inv.id;
  }

  interface BalanceOpts {
    htTotal: string;
    issuedAt: string;
    paidAt?: string;
    before?: boolean;
    docType?: "INVOICE" | "CREDIT_NOTE";
    correctedInvoiceId?: string;
  }

  async function addBalance(orgId: string, o: BalanceOpts): Promise<string> {
    const id = await addInvoice(orgId, {
      docType: o.docType,
      series: o.docType === "CREDIT_NOTE" ? "AV" : "FA",
      status: o.paidAt === undefined ? "ISSUED" : "PAID",
      htTotal: o.htTotal,
      issuedAt: o.issuedAt,
      paidAt: o.paidAt,
      correctedInvoiceId: o.correctedInvoiceId,
    });
    if (o.before === true) await basePrisma.invoice.update({ where: { id }, data: { issuedBeforeDepositCutover: true } });
    return id;
  }

  beforeAll(async () => {
    pg = await startPostgres();

    applyMigrations(pg.uri);

    process.env.DATABASE_URL = pg.uri;
    ({ basePrisma, forOrg, closeDb } = await import("@kessel/db"));
    const { RevenueReadService } = await import("./revenue-read.service");
    const { LegacyDepositsReadService } = await import("./legacy-deposits-read.service");
    service = new RevenueReadService(new LegacyDepositsReadService());

    for (const [id, s] of [
      [ORG_A, "a"],
      [ORG_B, "b"],
      [ORG_NEG, "neg"],
      [ORG_ZERO, "zero"],
      [ORG_SEQ, "seq"],
      [ORG_LEG, "leg"],
      [ORG_LEG_B, "legb"],
      [ORG_DRAFT, "draft"],
      [ORG_ADD, "add"],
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
    await seedDeposits();
  }, 120_000);

  // Scénarios acomptes : une organisation par famille de cas, pour ne pas bouger les chiffres historiques.
  async function seedDeposits(): Promise<void> {
    // Acompte facturé en mars et payé en mars, solde net émis en mai et payé en juin (D-12, D-14).
    await addDepositInvoice(ORG_SEQ, {
      status: "PAID",
      htTotal: "1000.00",
      issuedAt: "2026-03-10T10:00:00Z",
      paidAt: "2026-03-12T10:00:00Z",
      collectedAt: "2026-03-12T10:00:00Z",
    });
    await addBalance(ORG_SEQ, { htTotal: "2000.00", issuedAt: "2026-05-10T10:00:00Z", paidAt: "2026-06-10T10:00:00Z" });

    // Acomptes historiques sans facture : 300 HT en janvier, solde payé en février, bords de mois Paris.
    const legProject = await addProject(ORG_LEG, {
      total: "300.00",
      lines: [{ label: "Dev", qty: "1", unitPrice: "300.00", lineTotal: "300.00", vatRate: "0.2000" }],
    });
    await addPayment(ORG_LEG, { projectId: legProject, amountCents: 30000, paidAt: "2026-01-15T10:00:00Z", legacy: true });
    await addPayment(ORG_LEG, { projectId: legProject, kind: "BALANCE", amountCents: 10000, paidAt: "2026-02-03T10:00:00Z", legacy: true });
    await addPayment(ORG_LEG, { projectId: legProject, kind: "BALANCE", amountCents: 99999, status: "PENDING", paidAt: null, legacy: false });
    await addPayment(ORG_LEG, { projectId: legProject, amountCents: 5000, paidAt: "2026-01-31T23:30:00Z", legacy: true });
    await addPayment(ORG_LEG, { projectId: legProject, amountCents: 2000, paidAt: "2026-01-31T22:30:00Z", legacy: true });
    await addPayment(ORG_LEG, { projectId: legProject, amountCents: 888800, paidAt: "2025-12-20T10:00:00Z", legacy: true });
    // Snapshot en TTC : 1200.00 TTC encaissés = 1000.00 HT.
    const ttcProject = await addProject(ORG_LEG, {
      total: "1000.00",
      ttcTotal: "1200.00",
      lines: [{ label: "Dev", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00", vatRate: "0.2000" }],
    });
    await addPayment(ORG_LEG, { projectId: ttcProject, amountCents: 120000, paidAt: "2026-03-05T10:00:00Z", legacy: true });
    // Autre organisation : jamais visible chez ORG_LEG.
    const legProjectB = await addProject(ORG_LEG_B, { total: "7777.00", lines: [] });
    await addPayment(ORG_LEG_B, { projectId: legProjectB, amountCents: 777700, paidAt: "2026-01-20T10:00:00Z", legacy: true });

    // Brouillon d'acompte encaissé en mars (D-02, D-12, D-14).
    draftDepositInvoiceId = await addDepositInvoice(ORG_DRAFT, {
      status: "DRAFT",
      htTotal: "1000.00",
      issuedAt: null,
      paidAt: null,
      collectedAt: "2026-03-15T10:00:00.000Z",
    });

    // Reprises : solde net 700, 300 repris (D-15).
    const withReprise = async (
      issuedAt: string,
      o: { before?: boolean; link?: "PAYMENT" | "INVOICE" } = {},
    ): Promise<string> => {
      const id = await addBalance(ORG_ADD, { htTotal: "700.00", issuedAt, before: o.before });
      await addLine(id, { sourceType: "BUDGET", quantity: "1", unitPrice: "1000.00" });
      if (o.link === "PAYMENT") {
        const payment = await addPayment(ORG_ADD, { amountCents: 30000, paidAt: "2025-11-01T10:00:00Z", legacy: true });
        await addLine(id, { sourceType: "DEPOSIT", quantity: "-1", unitPrice: "300.00", depositPaymentId: payment });
      } else if (o.link === "INVOICE") {
        const dep = await addDepositInvoice(ORG_ADD, {
          status: "PAID",
          htTotal: "300.00",
          issuedAt: "2025-11-01T10:00:00Z",
          paidAt: "2025-11-02T10:00:00Z",
          collectedAt: "2025-11-02T10:00:00Z",
        });
        await addLine(id, { sourceType: "DEPOSIT", quantity: "-1", unitPrice: "300.00", depositInvoiceId: dep });
      } else {
        await addLine(id, { sourceType: "BUDGET", quantity: "-1", unitPrice: "300.00" });
      }
      return id;
    };
    await withReprise("2026-05-12T10:00:00Z"); // mai : 700 + 300
    await withReprise("2026-06-12T10:00:00Z", { before: true }); // juin : 700 seulement
    const carrier = await withReprise("2026-07-12T10:00:00Z"); // juillet : avoirée
    const creditNote = await addBalance(ORG_ADD, {
      htTotal: "-700.00",
      issuedAt: "2026-07-20T10:00:00Z",
      docType: "CREDIT_NOTE",
      correctedInvoiceId: carrier,
    });
    await addLine(creditNote, { sourceType: "BUDGET", quantity: "-1", unitPrice: "700.00" });
    const noReprise = await addBalance(ORG_ADD, { htTotal: "900.00", issuedAt: "2026-08-12T10:00:00Z" }); // août : 900
    await addLine(noReprise, { sourceType: "BUDGET", quantity: "1", unitPrice: "900.00" });
    await withReprise("2026-09-12T10:00:00Z", { link: "PAYMENT" }); // septembre : 700 + 300
    await withReprise("2026-10-12T10:00:00Z", { link: "INVOICE" }); // octobre : 700 (acompte facturé)
  }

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

  describe("acomptes (D-12 à D-15, DEP-03, DEP-04)", () => {
    const byMonth = <T extends { month: string }>(points: T[], month: string): T | undefined =>
      points.find((p) => p.month === month);
    const YEAR = { from: "2026-01-01", to: "2026-12-31" };

    it("acompte puis solde net : facturé mars 1000 et mai 2000, encaissé mars 1000 et juin 2000", async () => {
      const { points, totals } = await service.getRevenue(ORG_SEQ, { from: "2026-01-01", to: "2026-06-30" });
      expect(points.map((p) => p.invoiced)).toEqual(["0.00", "0.00", "1000.00", "0.00", "2000.00", "0.00"]);
      expect(points.map((p) => p.collected)).toEqual(["0.00", "0.00", "1000.00", "0.00", "0.00", "2000.00"]);
      expect(totals).toEqual({ invoiced: "3000.00", collected: "3000.00" });
    });

    it("acomptes historiques sans facture : encaissés à leur mois Paris, facturé 0, solde payé compté, PENDING ignoré", async () => {
      const dto = await service.getRevenue(ORG_LEG, { from: "2026-01-01", to: "2026-03-31" });
      // janvier : 300 + 20 (31/01 23:30 Paris) ; février : 100 + 50 (31/01 23:30Z = 01/02 00:30 Paris) ; mars : 1000 (TTC 1200)
      expect(dto.points.map((p) => p.collected)).toEqual(["320.00", "150.00", "1000.00"]);
      expect(dto.points.map((p) => p.invoiced)).toEqual(["0.00", "0.00", "0.00"]);
      expect(dto.hasActivity).toBe(true);
    });

    it("un paiement hors fenêtre est ignoré, une autre organisation est invisible", async () => {
      const dto = await service.getRevenue(ORG_LEG, { from: "2026-01-01", to: "2026-03-31" });
      expect(dto.totals.collected).toBe("1470.00");
      const none = await service.getRevenue(ORG_LEG, { from: "2026-07-01", to: "2026-08-31" });
      expect(none.totals).toEqual({ invoiced: "0.00", collected: "0.00" });
      expect(none.hasActivity).toBe(false);
      const b = await service.getRevenue(ORG_LEG_B, { from: "2026-01-01", to: "2026-03-31" });
      expect(b.totals.collected).toBe("7777.00");
    });

    it("brouillon d'acompte encaissé : encaissé en mars, facturé 0 ; émis en mai : facturé mai, encaissé mars une seule fois", async () => {
      const window = { from: "2026-01-01", to: "2026-06-30" };
      const draft = await service.getRevenue(ORG_DRAFT, window);
      expect(byMonth(draft.points, "2026-03")).toMatchObject({ collected: "1000.00", invoiced: "0.00" });
      expect(draft.totals).toEqual({ invoiced: "0.00", collected: "1000.00" });

      await basePrisma.invoice.update({
        where: { id: draftDepositInvoiceId },
        data: {
          status: "PAID",
          invoiceNumber: "FA-2026-9001",
          issuedAt: new Date("2026-05-05T10:00:00Z"),
          paidAt: new Date("2026-03-15T10:00:00.000Z"),
          htTotal: "1000.00",
          vatTotal: "0.00",
          ttcTotal: "1000.00",
        },
      });
      const issued = await service.getRevenue(ORG_DRAFT, window);
      expect(byMonth(issued.points, "2026-03")).toMatchObject({ collected: "1000.00", invoiced: "0.00" });
      expect(byMonth(issued.points, "2026-05")).toMatchObject({ collected: "0.00", invoiced: "1000.00" });
      expect(issued.totals).toEqual({ invoiced: "1000.00", collected: "1000.00" });
    });

    it("reprise d'un acompte sans facture : ajoutée au mois d'une facture postérieure à la bascule", async () => {
      const { points } = await service.getRevenue(ORG_ADD, YEAR);
      expect(byMonth(points, "2026-05")?.invoiced).toBe("1000.00");
      expect(byMonth(points, "2026-09")?.invoiced).toBe("1000.00");
    });

    it("facture antérieure à la bascule : facturé mensuel inchangé", async () => {
      const { points } = await service.getRevenue(ORG_ADD, YEAR);
      expect(byMonth(points, "2026-06")?.invoiced).toBe("700.00");
    });

    it("facture porteuse avoirée et avoir à ligne BUDGET négative : aucun ajout", async () => {
      const { points } = await service.getRevenue(ORG_ADD, YEAR);
      // 700 (porteuse) - 700 (avoir) ; ni +300 pour la porteuse, ni +700 pour la ligne de l'avoir
      expect(byMonth(points, "2026-07")?.invoiced).toBe("0.00");
    });

    it("sans ligne de reprise ou avec acompte facturé : rien n'est ajouté", async () => {
      const { points } = await service.getRevenue(ORG_ADD, YEAR);
      expect(byMonth(points, "2026-08")?.invoiced).toBe("900.00");
      expect(byMonth(points, "2026-10")?.invoiced).toBe("700.00");
    });

    it("la série reste triée par mois croissant avec les ajouts", async () => {
      const { points } = await service.getRevenue(ORG_ADD, YEAR);
      const months = points.map((p) => p.month);
      expect(months).toEqual([...months].sort());
      expect(months).toHaveLength(12);
    });
  });
});
