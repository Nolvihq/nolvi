import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { startPostgres } from "../../../tests/setup/testcontainers";
import { applyMigrations } from "../../../tests/setup/migrations";

// Reste disponible des acomptes (D-09, D-20, D-21, D-22) sur Postgres réel, sans mock.
// Le reste est DÉRIVÉ des lignes actives : aucune colonne à maintenir, un avoir libère par construction.

type ForOrg = typeof import("@kessel/db").forOrg;
type BasePrisma = typeof import("@kessel/db").basePrisma;
type CloseDb = typeof import("@kessel/db").closeDb;
type Availability = typeof import("./deposit-availability");

interface RateHt {
  ht: string;
  rate: string;
}

describe("listAvailableDeposits : reste par acompte et par taux (real Postgres)", () => {
  let pg: { uri: string; stop: () => Promise<void> };
  let forOrg: ForOrg;
  let basePrisma: BasePrisma;
  let closeDb: CloseDb;
  let availability: Availability;

  let seq = 0;

  async function seedProject(opts?: {
    ttcTotal?: string;
    lines?: { label: string; qty: string; unitPrice: string; lineTotal: string; vatRate?: string }[];
    regime?: "NORMAL" | "FRANCHISE";
  }): Promise<{ orgId: string; projectId: string }> {
    const n = ++seq;
    const orgId = `org-avail-${n}`;
    await basePrisma.organization.create({
      data: { id: orgId, name: `Org ${n}`, slug: orgId, vatRegime: opts?.regime ?? "NORMAL", defaultVatRate: "0.2" } as never,
    });
    const projectId = await seedProjectIn(orgId, opts);
    return { orgId, projectId };
  }

  async function seedProjectIn(orgId: string, opts?: Parameters<typeof seedProject>[0]): Promise<string> {
    const contact = await forOrg(orgId).contact.create({ data: { name: "Client", email: `c${++seq}@avail.test` } as never });
    const deal = await forOrg(orgId).deal.create({
      data: { title: "Deal", contactId: (contact as { id: string }).id, status: "WON" } as never,
    });
    const proposal = await forOrg(orgId).proposal.create({
      data: {
        dealId: (deal as { id: string }).id,
        title: "Prop",
        bodyJson: { type: "doc", content: [] },
        status: "SIGNED",
      } as never,
    });
    const lines = opts?.lines ?? [{ label: "Forfait", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00", vatRate: "0.2" }];
    const project = await forOrg(orgId).project.create({
      data: {
        dealId: (deal as { id: string }).id,
        proposalId: (proposal as { id: string }).id,
        title: "Projet",
        budgetSnapshot: {
          total: "1000.00",
          currency: "EUR",
          signedAt: "2026-01-01T00:00:00.000Z",
          ...(opts?.ttcTotal ? { ttcTotal: opts.ttcTotal } : {}),
          lines,
        },
      } as never,
    });
    return (project as { id: string }).id;
  }

  // Facture d'acompte (Payment PAID rattaché) : lignes DEPOSIT quantité 1, une par taux.
  async function seedDepositInvoice(
    orgId: string,
    projectId: string,
    opts: {
      status?: "DRAFT" | "ISSUED" | "PAID";
      rates?: RateHt[];
      number?: string;
      collectedAt?: string;
    } = {},
  ): Promise<string> {
    const n = ++seq;
    const collectedAt = opts.collectedAt ?? "2026-03-15T10:00:00.000Z";
    const rates = opts.rates ?? [{ ht: "1000.00", rate: "0.2" }];
    const payment = await basePrisma.payment.create({
      data: {
        orgId,
        projectId,
        stripePaymentIntentId: `pi_avail_${n}`,
        kind: "DEPOSIT",
        status: "PAID",
        amountCents: 120000,
        paidAt: new Date(collectedAt),
      },
    });
    const status = opts.status ?? "PAID";
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        projectId,
        docType: "INVOICE",
        series: "FA",
        status,
        invoiceNumber: status === "DRAFT" ? null : (opts.number ?? `FA-2026-${String(n).padStart(4, "0")}`),
        issuedAt: status === "DRAFT" ? null : new Date("2026-03-16T09:00:00Z"),
        depositPaymentId: payment.id,
        depositSnapshot: { collectedAt, collectedCents: 120000, gapCents: 0 },
        lines: {
          create: rates.map((r, i) => ({
            sourceType: "DEPOSIT",
            description: "Acompte",
            quantity: "1",
            unitPrice: r.ht,
            vatRate: r.rate,
            position: i,
          })),
        },
      } as never,
    });
    return inv.id;
  }

  // Facture finale portant des reprises liées (quantité -1, prix positif).
  async function seedBalance(
    orgId: string,
    projectId: string,
    reprises: { depositInvoiceId?: string; depositPaymentId?: string; ht: string; rate: string }[],
    status: "DRAFT" | "ISSUED" | "PAID" = "DRAFT",
  ): Promise<string> {
    const n = ++seq;
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        projectId,
        docType: "INVOICE",
        series: "FA",
        status,
        invoiceNumber: status === "DRAFT" ? null : `FA-2026-${String(900 + n).padStart(4, "0")}`,
        lines: {
          create: reprises.map((r, i) => ({
            sourceType: "DEPOSIT",
            description: "Reprise",
            quantity: "-1",
            unitPrice: r.ht,
            vatRate: r.rate,
            position: i,
            depositInvoiceId: r.depositInvoiceId ?? null,
            depositPaymentId: r.depositPaymentId ?? null,
          })),
        },
      } as never,
    });
    return inv.id;
  }

  async function seedCreditNote(orgId: string, projectId: string, correctedInvoiceId: string): Promise<void> {
    await basePrisma.invoice.create({
      data: { orgId, projectId, docType: "CREDIT_NOTE", series: "AV", status: "DRAFT", correctedInvoiceId } as never,
    });
  }

  async function seedLegacyPayment(
    orgId: string,
    projectId: string | null,
    opts: {
      amountCents?: number;
      kind?: "DEPOSIT" | "BALANCE";
      status?: "PENDING" | "PAID";
      legacy?: boolean;
      paidAt?: string;
    } = {},
  ): Promise<string> {
    const row = await basePrisma.payment.create({
      data: {
        orgId,
        projectId,
        stripePaymentIntentId: `pi_legacy_${++seq}`,
        kind: opts.kind ?? "DEPOSIT",
        status: opts.status ?? "PAID",
        amountCents: opts.amountCents ?? 12000,
        legacyUninvoiced: opts.legacy ?? true,
        paidAt: new Date(opts.paidAt ?? "2026-02-10T10:00:00Z"),
      },
    });
    return row.id;
  }

  // Facture active portant une ligne BUDGET négative sans lien : forme des brouillons d'avant la phase (Pitfall 11).
  async function seedLegacyDeductionInvoice(orgId: string, projectId: string): Promise<string> {
    const inv = await basePrisma.invoice.create({
      data: {
        orgId,
        projectId,
        docType: "INVOICE",
        series: "FA",
        status: "DRAFT",
        lines: {
          create: [
            { sourceType: "BUDGET", description: "Forfait", quantity: "1", unitPrice: "1000.00", vatRate: "0.2", position: 0 },
            { sourceType: "BUDGET", description: "Acompte déjà versé (10/02/2026)", quantity: "-1", unitPrice: "100.00", vatRate: "0.2", position: 1 },
          ],
        },
      } as never,
    });
    return inv.id;
  }

  const list = (orgId: string, projectId: string, opts?: { excludeInvoiceId?: string }) =>
    forOrg(orgId).$transaction((tx) => availability.listAvailableDeposits(tx, orgId, projectId, opts));

  beforeAll(async () => {
    pg = await startPostgres();
    applyMigrations(pg.uri);
    process.env.DATABASE_URL = pg.uri;
    ({ forOrg, basePrisma, closeDb } = await import("@kessel/db"));
    availability = await import("./deposit-availability");
  });

  afterAll(async () => {
    await closeDb?.();
    await pg?.stop();
  });

  describe("acompte facturé", () => {
    it("PAID à deux taux : byRate reprend ses lignes, collectedAt et TTC viennent de depositSnapshot", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId, {
        number: "FA-2026-0007",
        rates: [
          { ht: "500.00", rate: "0.2" },
          { ht: "100.00", rate: "0.055" },
        ],
      });

      const result = await list(orgId, projectId);

      expect(result).toEqual([
        {
          ref: { kind: "INVOICE", id },
          invoiceNumber: "FA-2026-0007",
          collectedAt: "2026-03-15T10:00:00.000Z",
          collectedAmountTtc: "1200.00",
          remainingHt: "600.00",
          byRate: [
            { vatRate: "0.055", remainingHt: "100.00" },
            { vatRate: "0.2", remainingHt: "500.00" },
          ],
          partiallyDeducted: false,
        },
      ]);
    });

    it("ISSUED est proposé", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId, { status: "ISSUED" });

      const result = await list(orgId, projectId);

      expect(result.map((d) => d.ref)).toEqual([{ kind: "INVOICE", id }]);
    });

    it("reprise active de 300 sur 1000 : reste 700, partiallyDeducted vrai", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      await seedBalance(orgId, projectId, [{ depositInvoiceId: id, ht: "300.00", rate: "0.2" }]);

      const [deposit] = await list(orgId, projectId);

      expect(deposit.remainingHt).toBe("700.00");
      expect(deposit.byRate).toEqual([{ vatRate: "0.2", remainingHt: "700.00" }]);
      expect(deposit.partiallyDeducted).toBe(true);
    });

    it("reprise sur une facture ISSUED ou un brouillon : comptée", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      await seedBalance(orgId, projectId, [{ depositInvoiceId: id, ht: "100.00", rate: "0.2" }], "ISSUED");
      await seedBalance(orgId, projectId, [{ depositInvoiceId: id, ht: "200.00", rate: "0.2" }], "DRAFT");

      const [deposit] = await list(orgId, projectId);

      expect(deposit.remainingHt).toBe("700.00");
    });

    it("facture porteuse avoirée : sa reprise est ignorée, le reste redevient 1000", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      const balance = await seedBalance(orgId, projectId, [{ depositInvoiceId: id, ht: "300.00", rate: "0.2" }], "ISSUED");
      await seedCreditNote(orgId, projectId, balance);

      const [deposit] = await list(orgId, projectId);

      expect(deposit.remainingHt).toBe("1000.00");
      expect(deposit.partiallyDeducted).toBe(false);
    });

    it("reprise portée par un avoir (ligne miroir liée) : ignorée", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      const cn = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "CREDIT_NOTE",
          series: "AV",
          status: "DRAFT",
          lines: {
            create: [
              { sourceType: "DEPOSIT", description: "miroir", quantity: "-1", unitPrice: "300.00", vatRate: "0.2", position: 0, depositInvoiceId: id },
            ],
          },
        } as never,
      });
      expect(cn.id).toBeTruthy();

      const [deposit] = await list(orgId, projectId);

      expect(deposit.remainingHt).toBe("1000.00");
    });

    it("acompte en brouillon, avoiré ou entièrement repris : absent", async () => {
      const { orgId, projectId } = await seedProject();
      await seedDepositInvoice(orgId, projectId, { status: "DRAFT" });
      const credited = await seedDepositInvoice(orgId, projectId);
      await seedCreditNote(orgId, projectId, credited);
      const consumed = await seedDepositInvoice(orgId, projectId);
      await seedBalance(orgId, projectId, [{ depositInvoiceId: consumed, ht: "1000.00", rate: "0.2" }], "ISSUED");

      expect(await list(orgId, projectId)).toEqual([]);
    });

    it("excludeInvoiceId ignore les reprises de cette facture", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      const balance = await seedBalance(orgId, projectId, [{ depositInvoiceId: id, ht: "300.00", rate: "0.2" }]);

      const [deposit] = await list(orgId, projectId, { excludeInvoiceId: balance });

      expect(deposit.remainingHt).toBe("1000.00");
      expect(deposit.partiallyDeducted).toBe(false);
    });

    it("tri : collectedAt croissant, puis id", async () => {
      const { orgId, projectId } = await seedProject();
      const late = await seedDepositInvoice(orgId, projectId, { collectedAt: "2026-05-01T10:00:00.000Z" });
      const early = await seedDepositInvoice(orgId, projectId, { collectedAt: "2026-01-01T10:00:00.000Z" });
      const tieA = await seedDepositInvoice(orgId, projectId, { collectedAt: "2026-03-01T10:00:00.000Z" });
      const tieB = await seedDepositInvoice(orgId, projectId, { collectedAt: "2026-03-01T10:00:00.000Z" });

      const ids = (await list(orgId, projectId)).map((d) => d.ref.id);

      expect(ids).toEqual([early, ...[tieA, tieB].sort(), late]);
    });
  });

  describe("acompte historique (v1.1)", () => {
    it("PAID legacy avec ttcTotal : proposé en PAYMENT, sans numéro, HT = TTC / (1 + taux)", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const id = await seedLegacyPayment(orgId, projectId, { amountCents: 12000 });

      const result = await list(orgId, projectId);

      expect(result).toEqual([
        {
          ref: { kind: "PAYMENT", id },
          invoiceNumber: null,
          collectedAt: "2026-02-10T10:00:00.000Z",
          collectedAmountTtc: "120.00",
          remainingHt: "100.00",
          byRate: [{ vatRate: "0.2", remainingHt: "100.00" }],
          partiallyDeducted: false,
        },
      ]);
    });

    it("snapshot sans ttcTotal (C-04) : le montant est une base HT, sans division", async () => {
      const { orgId, projectId } = await seedProject();
      await seedLegacyPayment(orgId, projectId, { amountCents: 12000 });

      const [deposit] = await list(orgId, projectId);

      expect(deposit.remainingHt).toBe("120.00");
    });

    it("org FRANCHISE : taux 0 du budget", async () => {
      const { orgId, projectId } = await seedProject({
        regime: "FRANCHISE",
        ttcTotal: "1000.00",
        lines: [{ label: "Forfait", qty: "1", unitPrice: "1000.00", lineTotal: "1000.00" }],
      });
      await seedLegacyPayment(orgId, projectId, { amountCents: 25000 });

      const [deposit] = await list(orgId, projectId);

      expect(deposit.byRate).toEqual([{ vatRate: "0", remainingHt: "250.00" }]);
    });

    it("une facture active portant une ligne BUDGET négative sans lien le rend absent (Pitfall 11, DEP-04)", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      await seedLegacyPayment(orgId, projectId);
      await seedLegacyDeductionInvoice(orgId, projectId);

      expect(await list(orgId, projectId)).toEqual([]);
    });

    it("cette facture avoirée : de nouveau proposé", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const id = await seedLegacyPayment(orgId, projectId);
      const legacyInvoice = await seedLegacyDeductionInvoice(orgId, projectId);
      await seedCreditNote(orgId, projectId, legacyInvoice);

      const result = await list(orgId, projectId);

      expect(result.map((d) => d.ref)).toEqual([{ kind: "PAYMENT", id }]);
    });

    it("un avoir à lignes BUDGET miroir négatives ne rend pas l'acompte absent", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const id = await seedLegacyPayment(orgId, projectId);
      await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "CREDIT_NOTE",
          series: "AV",
          status: "DRAFT",
          lines: {
            create: [{ sourceType: "BUDGET", description: "miroir", quantity: "-1", unitPrice: "100.00", vatRate: "0.2", position: 0 }],
          },
        } as never,
      });

      const result = await list(orgId, projectId);

      expect(result.map((d) => d.ref)).toEqual([{ kind: "PAYMENT", id }]);
    });

    it("reprise liée d'un acompte historique : reste décompté, avoir de la facture porteuse le libère (D-21)", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const id = await seedLegacyPayment(orgId, projectId, { amountCents: 12000 });
      const balance = await seedBalance(orgId, projectId, [{ depositPaymentId: id, ht: "40.00", rate: "0.2" }], "ISSUED");

      const [partial] = await list(orgId, projectId);
      expect(partial.remainingHt).toBe("60.00");
      expect(partial.partiallyDeducted).toBe(true);

      await seedCreditNote(orgId, projectId, balance);
      const [released] = await list(orgId, projectId);
      expect(released.remainingHt).toBe("100.00");
    });

    it("BALANCE PENDING, Payment non historique sans facture, autre projet : absents", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const otherProjectId = await seedProjectIn(orgId);
      await seedLegacyPayment(orgId, projectId, { kind: "BALANCE", status: "PENDING", legacy: false });
      await seedLegacyPayment(orgId, projectId, { legacy: false });
      await seedLegacyPayment(orgId, otherProjectId);

      expect(await list(orgId, projectId)).toEqual([]);
    });
  });

  describe("isolation", () => {
    it("autre organisation : aucun acompte, même avec l'identifiant de projet de l'autre", async () => {
      const a = await seedProject();
      const b = await seedProject({ ttcTotal: "1200.00" });
      await seedDepositInvoice(b.orgId, b.projectId);
      await seedLegacyPayment(b.orgId, b.projectId);

      expect(await list(a.orgId, a.projectId)).toEqual([]);
      expect(await list(a.orgId, b.projectId)).toEqual([]);
    });

    it("une reprise forgée d'une autre org ne décompte pas l'acompte", async () => {
      const a = await seedProject();
      const b = await seedProject();
      const id = await seedDepositInvoice(a.orgId, a.projectId);
      await seedBalance(b.orgId, b.projectId, [{ depositInvoiceId: id, ht: "900.00", rate: "0.2" }], "ISSUED");

      const [deposit] = await list(a.orgId, a.projectId);

      expect(deposit.remainingHt).toBe("1000.00");
    });
  });
  // === Synchronisation des reprises d'un brouillon, sous verrou (D-09, C-06, Pitfall 13) ===

  describe("syncDepositReprises", () => {
    // Brouillon de facture finale : lignes libres (base par taux) et sélection d'acomptes.
    async function seedFinalDraft(
      orgId: string,
      projectId: string,
      opts: { selection: { kind: "INVOICE" | "PAYMENT"; id: string }[] | null; free: RateHt[] },
    ): Promise<string> {
      const inv = await basePrisma.invoice.create({
        data: {
          orgId,
          projectId,
          docType: "INVOICE",
          series: "FA",
          status: "DRAFT",
          depositSelection: opts.selection,
          lines: {
            create: opts.free.map((l, i) => ({
              sourceType: "FREE",
              description: "Prestation",
              quantity: "1",
              unitPrice: l.ht,
              vatRate: l.rate,
              position: i,
            })),
          },
        } as never,
      });
      return inv.id;
    }

    const sync = (orgId: string, invoiceId: string) =>
      forOrg(orgId).$transaction((tx) => availability.syncDepositReprises(tx, orgId, invoiceId));

    const reprisesOf = async (invoiceId: string) =>
      (
        await basePrisma.invoiceLine.findMany({
          where: { invoiceId, OR: [{ depositInvoiceId: { not: null } }, { depositPaymentId: { not: null } }] },
          orderBy: { position: "asc" },
        })
      ).map((l) => ({
        depositInvoiceId: l.depositInvoiceId,
        depositPaymentId: l.depositPaymentId,
        quantity: l.quantity.toString(),
        unitPrice: l.unitPrice.toFixed(2),
        vatRate: l.vatRate.toString(),
        sourceType: l.sourceType,
      }));

    it("deux acomptes sélectionnés : le premier de la sélection consomme la base d'abord", async () => {
      const { orgId, projectId } = await seedProject();
      const first = await seedDepositInvoice(orgId, projectId, { rates: [{ ht: "600.00", rate: "0.2" }] });
      const second = await seedDepositInvoice(orgId, projectId, { rates: [{ ht: "600.00", rate: "0.2" }] });
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [
          { kind: "INVOICE", id: second },
          { kind: "INVOICE", id: first },
        ],
        free: [{ ht: "900.00", rate: "0.2" }],
      });

      await sync(orgId, draft);

      expect(await reprisesOf(draft)).toEqual([
        { depositInvoiceId: second, depositPaymentId: null, quantity: "-1", unitPrice: "600.00", vatRate: "0.2", sourceType: "DEPOSIT" },
        { depositInvoiceId: first, depositPaymentId: null, quantity: "-1", unitPrice: "300.00", vatRate: "0.2", sourceType: "DEPOSIT" },
      ]);
    });

    it("une ligne par acompte et par taux, plafonnée à la base de chaque taux", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId, {
        rates: [
          { ht: "500.00", rate: "0.2" },
          { ht: "100.00", rate: "0.055" },
        ],
      });
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [{ kind: "INVOICE", id: deposit }],
        free: [
          { ht: "200.00", rate: "0.2" },
          { ht: "400.00", rate: "0.055" },
        ],
      });

      await sync(orgId, draft);

      const lines = await reprisesOf(draft);
      expect(lines.map((l) => [l.vatRate, l.unitPrice])).toEqual([
        ["0.055", "100.00"],
        ["0.2", "200.00"],
      ]);
    });

    it("rejouée deux fois : même résultat", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId);
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [{ kind: "INVOICE", id: deposit }],
        free: [{ ht: "400.00", rate: "0.2" }],
      });

      await sync(orgId, draft);
      const once = await reprisesOf(draft);
      await sync(orgId, draft);

      expect(await reprisesOf(draft)).toEqual(once);
      expect(once).toHaveLength(1);
    });

    it("acompte sélectionné devenu indisponible (avoir) : ignoré, reprise retirée", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId);
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [{ kind: "INVOICE", id: deposit }],
        free: [{ ht: "400.00", rate: "0.2" }],
      });
      await sync(orgId, draft);
      expect(await reprisesOf(draft)).toHaveLength(1);
      await seedCreditNote(orgId, projectId, deposit);

      await sync(orgId, draft);

      expect(await reprisesOf(draft)).toEqual([]);
    });

    it("acompte historique sélectionné : ligne liée au paiement", async () => {
      const { orgId, projectId } = await seedProject({ ttcTotal: "1200.00" });
      const paymentId = await seedLegacyPayment(orgId, projectId, { amountCents: 12000 });
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [{ kind: "PAYMENT", id: paymentId }],
        free: [{ ht: "1000.00", rate: "0.2" }],
      });

      await sync(orgId, draft);

      expect(await reprisesOf(draft)).toEqual([
        { depositInvoiceId: null, depositPaymentId: paymentId, quantity: "-1", unitPrice: "100.00", vatRate: "0.2", sourceType: "DEPOSIT" },
      ]);
    });

    it("sélection nulle et aucune ligne liée : aucune écriture", async () => {
      const { orgId, projectId } = await seedProject();
      await seedDepositInvoice(orgId, projectId);
      const draft = await seedFinalDraft(orgId, projectId, { selection: null, free: [{ ht: "400.00", rate: "0.2" }] });
      const before = await basePrisma.invoiceLine.findMany({ where: { invoiceId: draft } });

      await sync(orgId, draft);

      expect(await basePrisma.invoiceLine.findMany({ where: { invoiceId: draft } })).toEqual(before);
    });

    it("sélection vide avec des lignes liées : les reprises sont retirées", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId);
      const draft = await seedFinalDraft(orgId, projectId, { selection: [], free: [{ ht: "400.00", rate: "0.2" }] });
      await basePrisma.invoiceLine.create({
        data: {
          invoiceId: draft,
          sourceType: "DEPOSIT",
          description: "Reprise",
          quantity: "-1",
          unitPrice: "100.00",
          vatRate: "0.2",
          position: 5,
          depositInvoiceId: deposit,
        },
      });

      await sync(orgId, draft);

      expect(await reprisesOf(draft)).toEqual([]);
      expect(await basePrisma.invoiceLine.count({ where: { invoiceId: draft } })).toBe(1);
    });

    it("la facture d'acompte elle-même : lignes DEPOSIT non liées intactes", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId, { status: "DRAFT" });
      const before = await basePrisma.invoiceLine.findMany({ where: { invoiceId: deposit } });

      await sync(orgId, deposit);

      expect(await basePrisma.invoiceLine.findMany({ where: { invoiceId: deposit } })).toEqual(before);
    });

    it("les reprises se placent après la dernière ligne", async () => {
      const { orgId, projectId } = await seedProject();
      const deposit = await seedDepositInvoice(orgId, projectId);
      const draft = await seedFinalDraft(orgId, projectId, {
        selection: [{ kind: "INVOICE", id: deposit }],
        free: [{ ht: "400.00", rate: "0.2" }],
      });

      await sync(orgId, draft);

      const lines = await basePrisma.invoiceLine.findMany({ where: { invoiceId: draft }, orderBy: { position: "asc" } });
      expect(lines.map((l) => l.sourceType)).toEqual(["FREE", "DEPOSIT"]);
      expect(lines[1].position).toBeGreaterThan(lines[0].position);
    });
  });

  describe("lockDeposits", () => {
    it("sérialise deux transactions sur le même acompte jusqu'au commit de la première", async () => {
      const { orgId, projectId } = await seedProject();
      const id = await seedDepositInvoice(orgId, projectId);
      const ref = { kind: "INVOICE" as const, id };
      const events: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const first = forOrg(orgId).$transaction(async (tx) => {
        await availability.lockDeposits(tx, orgId, [ref]);
        events.push("first-locked");
        await gate;
        events.push("first-done");
      });
      await vi.waitFor(() => expect(events).toContain("first-locked"));
      const second = forOrg(orgId).$transaction(async (tx) => {
        await availability.lockDeposits(tx, orgId, [ref]);
        events.push("second-locked");
      });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(events).toEqual(["first-locked"]);

      release();
      await Promise.all([first, second]);
      expect(events).toEqual(["first-locked", "first-done", "second-locked"]);
    });

    it("référence inconnue ou d'une autre org : aucune erreur, aucun oracle d'existence", async () => {
      const a = await seedProject();
      const b = await seedProject();
      const foreign = await seedDepositInvoice(b.orgId, b.projectId);
      const foreignPayment = await seedLegacyPayment(b.orgId, b.projectId);

      await expect(
        forOrg(a.orgId).$transaction((tx) =>
          availability.lockDeposits(tx, a.orgId, [
            { kind: "INVOICE", id: foreign },
            { kind: "PAYMENT", id: foreignPayment },
            { kind: "INVOICE", id: "00000000-0000-4000-8000-000000000000" },
          ]),
        ),
      ).resolves.toBeUndefined();
    });

    it("verrouille aussi un acompte historique, dans l'ordre des identifiants", async () => {
      const { orgId, projectId } = await seedProject();
      const invoiceId = await seedDepositInvoice(orgId, projectId);
      const paymentId = await seedLegacyPayment(orgId, projectId);

      await expect(
        forOrg(orgId).$transaction((tx) =>
          availability.lockDeposits(tx, orgId, [
            { kind: "PAYMENT", id: paymentId },
            { kind: "INVOICE", id: invoiceId },
          ]),
        ),
      ).resolves.toBeUndefined();
    });
  });
});
