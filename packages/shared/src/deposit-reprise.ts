import Decimal from "decimal.js";
import { allocateCentsLargestRemainder, groupBudgetByRate, type BudgetVatLineInput } from "./deposit-deduction";

// Reprise d'un acompte sur la facture de solde (D-07, D-09, D-18) — fonctions pures, sans I/O.
//
// RÈGLES :
//  - Une ligne de reprise par acompte et par taux (quantité -1, prix unitaire positif, BR-27).
//  - Le HT repris d'un couple acompte/taux est min(reste, base restante du même taux) : jamais plus que
//    le reste de l'acompte, jamais plus que la base de la facture (aucun groupe négatif).
//  - Le HT repris n'est jamais divisé : il se consomme en entier, donc Σ des reprises successives d'un
//    couple égale exactement son HT une fois consommé.
//  - Taux comparés par valeur numérique ; sortie triée par taux croissant (reproductible).
//  - HT d'un acompte historique (legacy) : C-04, un snapshot sans ttcTotal traite le montant en base HT.
//
// Pas de Decimal.set() global : chaque arrondi est explicite. Aucun Number sur un montant.

const AMOUNT_DECIMALS = 2;
const CENTS_PER_UNIT = 100;
const REPRISE_QUANTITY = "-1";
const THOUSANDS_GROUP = /\B(?=(\d{3})+(?!\d))/g;
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface RateAmount {
  vatRate: number;
  /** Montant HT, 2 décimales (string, jamais number). */
  ht: string;
}

export interface RepriseDeposit<R> {
  ref: R;
  /** Reste HT de l'acompte par taux. */
  perRate: readonly RateAmount[];
  label: (vatRate: number, ht: string) => string;
}

export interface RepriseLine<R> {
  ref: R;
  description: string;
  quantity: "-1";
  unitPrice: string;
  vatRate: number;
}

function roundAmount(value: Decimal): Decimal {
  return value.toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP);
}

/** Somme par taux (valeur numérique), arrondie à 2 décimales. */
function sumByRate(amounts: readonly RateAmount[]): Map<number, Decimal> {
  const byRate = new Map<number, Decimal>();
  for (const a of amounts) {
    byRate.set(a.vatRate, (byRate.get(a.vatRate) ?? new Decimal(0)).plus(a.ht));
  }
  for (const [rate, total] of byRate) byRate.set(rate, roundAmount(total));
  return byRate;
}

function toSortedAmounts(byRate: ReadonlyMap<number, Decimal>): RateAmount[] {
  return [...byRate.entries()]
    .filter(([, ht]) => ht.gt(0))
    .sort(([a], [b]) => a - b)
    .map(([vatRate, ht]) => ({ vatRate, ht: ht.toFixed(AMOUNT_DECIMALS) }));
}

/**
 * Reste HT par taux : total moins consommé. Jamais négatif, taux à 0 omis, taux croissants.
 */
export function remainingByRate(total: readonly RateAmount[], consumed: readonly RateAmount[]): RateAmount[] {
  const used = sumByRate(consumed);
  const rest = new Map<number, Decimal>();
  for (const [rate, ht] of sumByRate(total)) {
    rest.set(rate, Decimal.max(ht.minus(used.get(rate) ?? 0), 0));
  }
  return toSortedAmounts(rest);
}

/**
 * Lignes de reprise : acomptes dans l'ordre reçu, taux croissants, une ligne par couple acompte/taux.
 * `bases` = base HT par taux de la facture, hors reprises.
 */
export function buildDepositRepriseLines<R>(input: {
  bases: readonly RateAmount[];
  deposits: readonly RepriseDeposit<R>[];
}): RepriseLine<R>[] {
  const baseLeft = sumByRate(input.bases);
  const lines: RepriseLine<R>[] = [];

  for (const deposit of input.deposits) {
    for (const { vatRate, ht: rest } of toSortedAmounts(sumByRate(deposit.perRate))) {
      const taken = Decimal.min(rest, baseLeft.get(vatRate) ?? 0);
      if (taken.lte(0)) continue;
      baseLeft.set(vatRate, (baseLeft.get(vatRate) ?? new Decimal(0)).minus(taken));
      const unitPrice = taken.toFixed(AMOUNT_DECIMALS);
      lines.push({
        ref: deposit.ref,
        description: deposit.label(vatRate, unitPrice),
        quantity: REPRISE_QUANTITY,
        unitPrice,
        vatRate,
      });
    }
  }
  return lines;
}

/**
 * HT par taux d'un acompte historique (Payment legacyUninvoiced), sans plafonnement (C-04).
 * Le montant est réparti au prorata du budget (plus fort reste) ; paymentsAreTtc faux : HT = part.
 * Sans budget exploitable : un seul groupe au taux de repli.
 */
export function legacyDepositHtByRate(input: {
  amountCents: number;
  budgetLines: readonly BudgetVatLineInput[];
  paymentsAreTtc: boolean;
  fallbackRate: number;
}): RateAmount[] {
  if (input.amountCents <= 0) return [];
  let groups = groupBudgetByRate(input.budgetLines, input.paymentsAreTtc);
  if (groups.length === 0 || groups.every((g) => g.weight.lte(0))) {
    groups = [{ rate: input.fallbackRate, remainingHt: new Decimal(0), weight: new Decimal(1) }];
  }
  const shares = allocateCentsLargestRemainder(
    input.amountCents,
    groups.map((g) => g.weight),
  );

  const result: RateAmount[] = [];
  groups.forEach((group, i) => {
    const share = shares[i].div(CENTS_PER_UNIT);
    const rawHt = input.paymentsAreTtc ? share.div(new Decimal(1).plus(group.rate)) : share;
    const ht = roundAmount(rawHt);
    if (ht.gt(0)) result.push({ vatRate: group.rate, ht: ht.toFixed(AMOUNT_DECIMALS) });
  });
  return result;
}

function formatDateFr(ymd: string): string {
  const m = YMD_PATTERN.exec(ymd);
  if (!m) throw new Error(`date invalide (YYYY-MM-DD attendu) : ${ymd}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** 0.2 -> "20", 0.055 -> "5,5". */
export function formatVatRatePercent(vatRate: number): string {
  return new Decimal(vatRate).mul(100).toFixed().replace(".", ",");
}

/**
 * "1200.00" -> "1 200,00 €" : espaces simples, virgule décimale, sans Intl pour que le libellé reste
 * identique dans les deux moteurs PDF et le XML.
 */
export function formatEurosFr(amount: string): string {
  const fixed = new Decimal(amount).toFixed(AMOUNT_DECIMALS);
  const negative = fixed.startsWith("-");
  const [integer, decimals] = (negative ? fixed.slice(1) : fixed).split(".");
  return `${negative ? "-" : ""}${integer.replace(THOUSANDS_GROUP, " ")},${decimals} €`;
}

/** Libellé D-07 : acompte numéroté (numéro, date d'émission, taux). */
export function repriseLabelForInvoice(number: string, issuedOn: string, vatRate: number): string {
  return `Reprise acompte ${number} du ${formatDateFr(issuedOn)} (TVA ${formatVatRatePercent(vatRate)} %)`;
}

/** Libellé D-18 : acompte v1.1 sans facture (date d'encaissement, TTC, part HT), sans numéro. */
export function repriseLabelForPayment(paidOn: string, ttcCents: number, vatRate: number, ht: string): string {
  const ttc = formatEurosFr(new Decimal(ttcCents).div(CENTS_PER_UNIT).toFixed(AMOUNT_DECIMALS));
  return `Reprise acompte versé le ${formatDateFr(paidOn)} (${ttc} TTC ; part HT reprise à ${formatVatRatePercent(vatRate)} % : ${formatEurosFr(ht)})`;
}
