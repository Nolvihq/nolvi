import Decimal from "decimal.js";
import type { forOrg, Prisma } from "@kessel/db";
import {
  InvoiceDocType,
  InvoiceSource,
  InvoiceStatus,
  MAX_DEPOSIT_REFS,
  buildDepositRepriseLines,
  depositLabelLocale,
  legacyDepositHtByRate,
  parisToday,
  remainingByRate,
  repriseLabelForInvoice,
  repriseLabelForPayment,
  resolveLineVatRate,
  type AvailableDepositDto,
  type DepositLabelLocale,
  type DepositRef,
  type DepositSnapshot,
  type RateAmount,
} from "@kessel/shared";

// Reste disponible des acomptes d'un projet (D-09, D-20, D-21, D-22).
//
// Le reste est DÉRIVÉ, jamais stocké : total de l'acompte moins les reprises ACTIVES. Une reprise est active
// quand sa ligne est liée à l'acompte et que sa facture est une INVOICE DRAFT/ISSUED/PAID sans avoir (même
// définition que l'avoir d'un acompte, credit-note.service.ts). L'avoir d'une facture finale libère donc ses
// acomptes sans aucune écriture (D-21).

// Client transactionnel scopé org, tel que reçu par forOrg(orgId).$transaction(cb).
export type OrgTransaction = Parameters<Parameters<ReturnType<typeof forOrg>["$transaction"]>[0]>[0];

const AMOUNT_DECIMALS = 2;
const CENTS_PER_UNIT = 100;
const ACTIVE_STATUSES = [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED, InvoiceStatus.PAID];
const LEGACY_PAYMENT_KINDS = ["DEPOSIT", "BALANCE"] as const;

// Forme d'un budgetSnapshot JSONB (Project.budgetSnapshot) : seules les lignes et le marqueur TTC comptent ici.
type BudgetSnapshotShape = {
  ttcTotal?: string;
  lines?: { label: string; qty: string; unitPrice: string; lineTotal: string; vatRate?: string }[];
};

type LineAmountRow = { quantity: { toString(): string }; unitPrice: { toString(): string }; vatRate: { toString(): string } };

// Acompte proposable, avec ce qu'il faut pour écrire le libellé de reprise.
export interface LoadedDeposit {
  dto: AvailableDepositDto;
  /** Date d'émission : facture d'acompte numérotée seulement. */
  issuedAt: Date | null;
  /** Date d'encaissement : acompte v1.1 seulement. */
  paidAt: Date | null;
  /** Date de rattachement par le balayage du démarrage (G-03-1) : acompte v1.1 balayé seulement. */
  legacySweptAt: Date | null;
  collectedCents: number;
}

const refKey = (ref: DepositRef): string => `${ref.kind}:${ref.id}`;

// HT par taux d'un ensemble de lignes : Σ quantité x prix, arrondi ROUND_HALF_UP. Number sur un taux, jamais un montant.
function amountsByRate(lines: readonly LineAmountRow[], sign: 1 | -1 = 1): RateAmount[] {
  const byRate = new Map<number, Decimal>();
  for (const l of lines) {
    const rate = Number(l.vatRate.toString());
    const ht = new Decimal(l.quantity.toString()).mul(l.unitPrice.toString()).mul(sign);
    byRate.set(rate, (byRate.get(rate) ?? new Decimal(0)).plus(ht));
  }
  return [...byRate.entries()].map(([vatRate, ht]) => ({
    vatRate,
    ht: ht.toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP).toFixed(AMOUNT_DECIMALS),
  }));
}

const centsToAmount = (cents: number): string => new Decimal(cents).div(CENTS_PER_UNIT).toFixed(AMOUNT_DECIMALS);

async function loadInvoiceDeposits(
  tx: OrgTransaction,
  orgId: string,
  projectId: string,
): Promise<{ ref: DepositRef; invoiceNumber: string | null; collectedAt: string; collectedCents: number; issuedAt: Date | null; total: RateAmount[] }[]> {
  const invoices = (await tx.invoice.findMany({
    where: {
      orgId,
      projectId,
      docType: InvoiceDocType.INVOICE,
      depositPaymentId: { not: null },
      status: { in: [InvoiceStatus.ISSUED, InvoiceStatus.PAID] },
      creditNotes: { none: {} },
    },
    include: { lines: true },
  })) as unknown as {
    id: string;
    invoiceNumber: string | null;
    issuedAt: Date | null;
    createdAt: Date;
    depositSnapshot: unknown;
    lines: LineAmountRow[];
  }[];

  return invoices.map((inv) => {
    const snapshot = inv.depositSnapshot as DepositSnapshot | null;
    return {
      ref: { kind: "INVOICE", id: inv.id },
      invoiceNumber: inv.invoiceNumber ?? null,
      collectedAt: snapshot?.collectedAt ?? (inv.issuedAt ?? inv.createdAt).toISOString(),
      collectedCents: snapshot?.collectedCents ?? 0,
      issuedAt: inv.issuedAt ?? null,
      total: amountsByRate(inv.lines),
    };
  });
}

// Acomptes v1.1 sans facture (C-03). Pitfall 11 : une facture active du projet portant une ligne BUDGET négative
// sans lien (brouillon d'avant la phase) est réputée les avoir tous repris. docType INVOICE obligatoire : un avoir
// porte le même motif en miroir.
async function loadLegacyDeposits(
  tx: OrgTransaction,
  orgId: string,
  projectId: string,
): Promise<
  { ref: DepositRef; collectedAt: string; paidAt: Date; legacySweptAt: Date | null; collectedCents: number; total: RateAmount[] }[]
> {
  const payments = (await tx.payment.findMany({
    where: { orgId, projectId, legacyUninvoiced: true, status: "PAID", kind: { in: [...LEGACY_PAYMENT_KINDS] } },
    select: { id: true, amountCents: true, paidAt: true, updatedAt: true, legacySweptAt: true },
  })) as { id: string; amountCents: number; paidAt: Date | null; updatedAt: Date; legacySweptAt: Date | null }[];
  if (payments.length === 0) return [];

  const consumedByLegacyInvoice = await tx.invoice.findFirst({
    where: {
      orgId,
      projectId,
      docType: InvoiceDocType.INVOICE,
      status: { in: ACTIVE_STATUSES },
      creditNotes: { none: {} },
      lines: {
        some: { sourceType: InvoiceSource.BUDGET, quantity: { lt: 0 }, depositInvoiceId: null, depositPaymentId: null },
      },
    },
    select: { id: true },
  });
  if (consumedByLegacyInvoice) return [];

  const project = (await tx.project.findFirst({ where: { id: projectId, orgId }, select: { budgetSnapshot: true } })) as {
    budgetSnapshot: unknown;
  } | null;
  // Organization est hors SCOPED_MODELS : filtre par id explicite.
  const org = await tx.organization.findUnique({
    where: { id: orgId },
    select: { vatRegime: true, defaultVatRate: true },
  });
  if (!project || !org) return [];

  const snapshot = (project.budgetSnapshot ?? {}) as BudgetSnapshotShape;
  const orgDefaultRate = org.defaultVatRate.toString();
  const budgetLines = (snapshot.lines ?? []).map((l) => ({
    quantity: l.qty,
    unitPrice: l.unitPrice,
    vatRate: resolveLineVatRate(org.vatRegime, l.vatRate, orgDefaultRate),
  }));
  // C-04 : un snapshot sans ttcTotal porte des paiements en base HT.
  const paymentsAreTtc = snapshot.ttcTotal !== undefined;
  const fallbackRate = resolveLineVatRate(org.vatRegime, null, orgDefaultRate);

  return payments.map((p) => {
    const paidAt = p.paidAt ?? p.updatedAt;
    return {
      ref: { kind: "PAYMENT", id: p.id },
      collectedAt: paidAt.toISOString(),
      paidAt,
      legacySweptAt: p.legacySweptAt,
      collectedCents: p.amountCents,
      total: legacyDepositHtByRate({ amountCents: p.amountCents, budgetLines, paymentsAreTtc, fallbackRate }),
    };
  });
}

// Reprises actives, par acompte. InvoiceLine n'a pas d'orgId (scopé via la facture) et tx.invoiceLine n'est pas
// scopé : le filtre invoice.orgId est obligatoire (T-3-19).
async function loadActiveReprises(
  tx: OrgTransaction,
  orgId: string,
  refs: readonly DepositRef[],
  excludeInvoiceId: string | undefined,
): Promise<Map<string, RateAmount[]>> {
  const result = new Map<string, RateAmount[]>();
  if (refs.length === 0) return result;
  const invoiceIds = refs.filter((r) => r.kind === "INVOICE").map((r) => r.id);
  const paymentIds = refs.filter((r) => r.kind === "PAYMENT").map((r) => r.id);

  const rows = (await tx.invoiceLine.findMany({
    where: {
      OR: [{ depositInvoiceId: { in: invoiceIds } }, { depositPaymentId: { in: paymentIds } }],
      invoice: {
        orgId,
        docType: InvoiceDocType.INVOICE,
        status: { in: ACTIVE_STATUSES },
        creditNotes: { none: {} },
        ...(excludeInvoiceId ? { id: { not: excludeInvoiceId } } : {}),
      },
    },
    select: { depositInvoiceId: true, depositPaymentId: true, quantity: true, unitPrice: true, vatRate: true },
  })) as (LineAmountRow & { depositInvoiceId: string | null; depositPaymentId: string | null })[];

  const grouped = new Map<string, LineAmountRow[]>();
  for (const row of rows) {
    const key = row.depositInvoiceId
      ? refKey({ kind: "INVOICE", id: row.depositInvoiceId })
      : refKey({ kind: "PAYMENT", id: row.depositPaymentId as string });
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  // Une reprise a une quantité négative et un prix positif : le HT consommé est l'opposé du produit.
  for (const [key, lines] of grouped) result.set(key, amountsByRate(lines, -1));
  return result;
}

/**
 * Acomptes du projet encore repris en tout ou partie, avec les données de libellé. Lit via `tx` ; à appeler SOUS
 * verrou (lockDeposits) quand le résultat décide d'une écriture.
 */
export async function loadAvailableDeposits(
  tx: OrgTransaction,
  orgId: string,
  projectId: string,
  opts?: { excludeInvoiceId?: string },
): Promise<LoadedDeposit[]> {
  const invoiceDeposits = await loadInvoiceDeposits(tx, orgId, projectId);
  const legacyDeposits = await loadLegacyDeposits(tx, orgId, projectId);
  const candidates = [
    ...invoiceDeposits.map((d) => ({ ...d, paidAt: null as Date | null, legacySweptAt: null as Date | null })),
    ...legacyDeposits.map((d) => ({ ...d, invoiceNumber: null as string | null, issuedAt: null as Date | null })),
  ];
  const consumed = await loadActiveReprises(tx, orgId, candidates.map((c) => c.ref), opts?.excludeInvoiceId);

  const loaded: LoadedDeposit[] = [];
  for (const c of candidates) {
    const used = consumed.get(refKey(c.ref)) ?? [];
    const rest = remainingByRate(c.total, used);
    if (rest.length === 0) continue;
    const remaining = rest.reduce((sum, r) => sum.plus(r.ht), new Decimal(0));
    loaded.push({
      dto: {
        ref: c.ref,
        invoiceNumber: c.invoiceNumber,
        collectedAt: c.collectedAt,
        collectedAmountTtc: centsToAmount(c.collectedCents),
        remainingHt: remaining.toFixed(AMOUNT_DECIMALS),
        byRate: rest.map((r) => ({ vatRate: String(r.vatRate), remainingHt: r.ht })),
        partiallyDeducted: used.length > 0,
      },
      issuedAt: c.issuedAt,
      paidAt: c.paidAt,
      legacySweptAt: c.legacySweptAt,
      collectedCents: c.collectedCents,
    });
  }
  // Dates ISO de même forme et identifiants comparés par code : tri stable et reproductible.
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return loaded.sort((a, b) => compare(a.dto.collectedAt, b.dto.collectedAt) || compare(a.dto.ref.id, b.dto.ref.id));
}

/** Facture candidate à la garde d'émission : ce que findUndeductedDeposits lit d'un solde. */
export interface UndeductedCheckInvoice {
  id: string;
  projectId: string;
  depositSelection: unknown;
  lines: (LineAmountRow & {
    sourceType: string;
    depositInvoiceId?: string | null;
    depositPaymentId?: string | null;
  })[];
}

/**
 * Factures d'acompte disponibles qu'un solde laisse de côté (CR-01). Un solde est une facture qui porte une ligne
 * BUDGET de quantité positive (D-09 : acomptes cochés d'office avec le budget) ; toute autre facture renvoie `[]`
 * sans lecture. Un acompte est écarté s'il figure dans la sélection ou est cité par une ligne (INVOICE ou PAYMENT),
 * s'il est un paiement v1.1 marqué par la migration (legacySweptAt nul : toujours proposé à la composition,
 * hypothèse A-2, valable pour ce seul cas) ou s'il n'a plus de reste à un taux où le solde garde une base nette
 * positive. Un paiement rattaché par le balayage du démarrage (legacySweptAt non nul) a pu apparaître après la
 * composition du solde : il est gardé comme une facture d'acompte numérotée (décision du 2026-11-20, G-03-1).
 * La lecture s'exécute sous le verrou consultatif par projet que prend issueWithinTx (clé `deposit-guard:<projectId>`),
 * partagé avec l'émission de l'acompte automatique : un acompte concurrent est vu ici ou émis après le solde (03 IN-06).
 */
export async function findUndeductedDeposits(
  tx: OrgTransaction,
  orgId: string,
  invoice: UndeductedCheckInvoice,
): Promise<LoadedDeposit[]> {
  const isBalance = invoice.lines.some(
    (l) => l.sourceType === InvoiceSource.BUDGET && new Decimal(l.quantity.toString()).gt(0),
  );
  if (!isBalance) return [];

  const covered = new Set<string>(
    (normalizeDepositRefs(invoice.depositSelection) ?? []).map(refKey),
  );
  for (const l of invoice.lines) {
    if (l.depositInvoiceId) covered.add(refKey({ kind: "INVOICE", id: l.depositInvoiceId }));
    if (l.depositPaymentId) covered.add(refKey({ kind: "PAYMENT", id: l.depositPaymentId }));
  }
  const openRates = new Set(
    amountsByRate(invoice.lines)
      .filter((r) => new Decimal(r.ht).gt(0))
      .map((r) => r.vatRate),
  );
  if (openRates.size === 0) return [];

  const available = await loadAvailableDeposits(tx, orgId, invoice.projectId);
  return available.filter(
    (d) =>
      (d.dto.ref.kind === "INVOICE" || d.legacySweptAt !== null) &&
      !covered.has(refKey(d.dto.ref)) &&
      d.dto.byRate.some((r) => openRates.has(Number(r.vatRate)) && new Decimal(r.remainingHt).gt(0)),
  );
}

export async function listAvailableDeposits(
  tx: OrgTransaction,
  orgId: string,
  projectId: string,
  opts?: { excludeInvoiceId?: string },
): Promise<AvailableDepositDto[]> {
  return (await loadAvailableDeposits(tx, orgId, projectId, opts)).map((d) => d.dto);
}


const MAX_REF_ID_LENGTH = 64;
const DEPOSIT_REF_KINDS: readonly DepositRef["kind"][] = ["INVOICE", "PAYMENT"];
const LINKED_LINE_FILTER = { OR: [{ depositInvoiceId: { not: null } }, { depositPaymentId: { not: null } }] };

/**
 * Références d'acompte dédoublonnées, dans l'ordre reçu. `null` si la forme est invalide : l'appelant décide
 * (400 pour une saisie client, ignoré pour une sélection déjà stockée).
 */
export function normalizeDepositRefs(raw: unknown): DepositRef[] | null {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_DEPOSIT_REFS) return null;
  const refs = new Map<string, DepositRef>();
  for (const item of raw) {
    const { kind, id } = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const isValidKind = DEPOSIT_REF_KINDS.includes(kind as DepositRef["kind"]);
    const isValidId = typeof id === "string" && id.length > 0 && id.length <= MAX_REF_ID_LENGTH;
    if (!isValidKind || !isValidId) return null;
    const ref: DepositRef = { kind: kind as DepositRef["kind"], id };
    refs.set(refKey(ref), ref);
  }
  return [...refs.values()];
}

/**
 * Verrou de ligne sur chaque acompte, dans l'ordre fixe des identifiants (pas d'interblocage entre deux
 * créations qui visent les mêmes acomptes). Même verrou que l'avoir d'un acompte (credit-note.service.ts) : un avoir
 * et une reprise ne peuvent pas se croiser (C-06). orgId explicite : le SQL brut n'est pas scopé par forOrg.
 * Une référence absente ne lève rien : aucun oracle d'existence, le contrôle de disponibilité tranche.
 */
export async function lockDeposits(tx: OrgTransaction, orgId: string, refs: readonly DepositRef[]): Promise<void> {
  const unique = [...new Map(refs.map((ref) => [refKey(ref), ref])).values()];
  unique.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const ref of unique) {
    if (ref.kind === "INVOICE") {
      await tx.$queryRaw`SELECT "id" FROM "Invoice"
        WHERE "id" = ${ref.id} AND "orgId" = ${orgId}
        FOR UPDATE`;
    } else {
      await tx.$queryRaw`SELECT "id" FROM "Payment"
        WHERE "id" = ${ref.id} AND "orgId" = ${orgId}
        FOR UPDATE`;
    }
  }
}

// Langue du libellé : celle de l'organisation à la création des lignes (I18N-01) ; les lignes déjà stockées ne sont pas relues.
function repriseLabel(deposit: LoadedDeposit, locale: DepositLabelLocale): (vatRate: number, ht: string) => string {
  const { ref, invoiceNumber, collectedAt } = deposit.dto;
  if (ref.kind === "INVOICE") {
    const issuedOn = parisToday(deposit.issuedAt ?? new Date(collectedAt));
    return (vatRate) => repriseLabelForInvoice(invoiceNumber ?? "", issuedOn, vatRate, locale);
  }
  const paidOn = parisToday(deposit.paidAt ?? new Date(collectedAt));
  return (vatRate, ht) => repriseLabelForPayment(paidOn, deposit.collectedCents, vatRate, ht, locale);
}

/**
 * Régénère les lignes de reprise d'un brouillon de facture finale (Pitfall 13) : elles sont DÉRIVÉES de la
 * sélection `depositSelection` et des lignes non liées, jamais éditées. Appelée après toute mutation du brouillon,
 * sous le verrou de la facture ; verrouille les acomptes AVANT de lire leur reste (C-06).
 * Une sélection sans base au même taux ne produit aucune ligne et reste conservée : la reprise apparaît dès
 * qu'une base existe.
 */
export async function syncDepositReprises(tx: OrgTransaction, orgId: string, invoiceId: string): Promise<void> {
  const invoice = (await tx.invoice.findFirst({
    where: { id: invoiceId },
    select: { projectId: true, docType: true, depositSelection: true },
  })) as { projectId: string | null; docType: string; depositSelection: unknown } | null;
  if (!invoice) return;

  const selection = normalizeDepositRefs(invoice.depositSelection) ?? [];
  const linked = (await tx.invoiceLine.findMany({
    where: { invoiceId, ...LINKED_LINE_FILTER },
    select: { depositInvoiceId: true, depositPaymentId: true },
  })) as { depositInvoiceId: string | null; depositPaymentId: string | null }[];
  if (selection.length === 0 && linked.length === 0) return;
  if (invoice.docType !== InvoiceDocType.INVOICE || !invoice.projectId) return;

  const linkedRefs: DepositRef[] = linked.map((l) =>
    l.depositInvoiceId
      ? { kind: "INVOICE", id: l.depositInvoiceId }
      : { kind: "PAYMENT", id: l.depositPaymentId as string },
  );
  await lockDeposits(tx, orgId, [...selection, ...linkedRefs]);

  // Suppression par lien, pas par sourceType : une facture d'acompte porte ses propres lignes DEPOSIT non liées.
  await tx.invoiceLine.deleteMany({ where: { invoiceId, ...LINKED_LINE_FILTER } });
  const remaining = (await tx.invoiceLine.findMany({
    where: { invoiceId },
    select: { quantity: true, unitPrice: true, vatRate: true, position: true },
  })) as (LineAmountRow & { position: number })[];

  const available = await loadAvailableDeposits(tx, orgId, invoice.projectId, { excludeInvoiceId: invoiceId });
  // Organization est hors SCOPED_MODELS : filtre par id explicite.
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { defaultLocale: true } });
  const locale = depositLabelLocale(org?.defaultLocale);
  const byKey = new Map(available.map((d) => [refKey(d.dto.ref), d]));
  const deposits = selection.flatMap((ref) => byKey.get(refKey(ref)) ?? []).map((d) => ({
    ref: d.dto.ref,
    perRate: d.dto.byRate.map((r) => ({ vatRate: Number(r.vatRate), ht: r.remainingHt })),
    label: repriseLabel(d, locale),
  }));

  const lines = buildDepositRepriseLines({ bases: amountsByRate(remaining), deposits });
  if (lines.length === 0) return;

  let position = remaining.reduce((max, l) => Math.max(max, l.position), -1) + 1;
  await tx.invoiceLine.createMany({
    data: lines.map((line): Prisma.InvoiceLineCreateManyInput => ({
      invoiceId,
      sourceType: InvoiceSource.DEPOSIT,
      timeEntryId: null,
      description: line.description,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      vatRate: line.vatRate,
      position: position++,
      depositInvoiceId: line.ref.kind === "INVOICE" ? line.ref.id : null,
      depositPaymentId: line.ref.kind === "PAYMENT" ? line.ref.id : null,
    })),
  });
}
