import Decimal from "decimal.js";
import type { forOrg } from "@kessel/db";
import {
  InvoiceDocType,
  InvoiceSource,
  InvoiceStatus,
  legacyDepositHtByRate,
  remainingByRate,
  resolveLineVatRate,
  type AvailableDepositDto,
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
  projectId: string,
): Promise<{ ref: DepositRef; invoiceNumber: string | null; collectedAt: string; collectedCents: number; issuedAt: Date | null; total: RateAmount[] }[]> {
  const invoices = (await tx.invoice.findMany({
    where: {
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
): Promise<{ ref: DepositRef; collectedAt: string; paidAt: Date; collectedCents: number; total: RateAmount[] }[]> {
  const payments = (await tx.payment.findMany({
    where: { projectId, legacyUninvoiced: true, status: "PAID", kind: { in: [...LEGACY_PAYMENT_KINDS] } },
    select: { id: true, amountCents: true, paidAt: true, updatedAt: true },
  })) as { id: string; amountCents: number; paidAt: Date | null; updatedAt: Date }[];
  if (payments.length === 0) return [];

  const consumedByLegacyInvoice = await tx.invoice.findFirst({
    where: {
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

  const project = (await tx.project.findFirst({ where: { id: projectId }, select: { budgetSnapshot: true } })) as {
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
  const invoiceDeposits = await loadInvoiceDeposits(tx, projectId);
  const legacyDeposits = await loadLegacyDeposits(tx, orgId, projectId);
  const candidates = [
    ...invoiceDeposits.map((d) => ({ ...d, paidAt: null as Date | null })),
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
      collectedCents: c.collectedCents,
    });
  }
  // Dates ISO de même forme et identifiants comparés par code : tri stable et reproductible.
  const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return loaded.sort((a, b) => compare(a.dto.collectedAt, b.dto.collectedAt) || compare(a.dto.ref.id, b.dto.ref.id));
}

export async function listAvailableDeposits(
  tx: OrgTransaction,
  orgId: string,
  projectId: string,
  opts?: { excludeInvoiceId?: string },
): Promise<AvailableDepositDto[]> {
  return (await loadAvailableDeposits(tx, orgId, projectId, opts)).map((d) => d.dto);
}

export async function lockDeposits(_tx: OrgTransaction, _orgId: string, _refs: readonly DepositRef[]): Promise<void> {
  throw new Error("not implemented");
}

export async function syncDepositReprises(_tx: OrgTransaction, _orgId: string, _invoiceId: string): Promise<void> {
  throw new Error("not implemented");
}
