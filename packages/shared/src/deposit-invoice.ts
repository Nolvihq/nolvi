import Decimal from "decimal.js";
import { allocateCentsLargestRemainder, groupBudgetByRate, type BudgetVatLineInput } from "./deposit-deduction";
import { DEPOSIT_LABELS, formatRatePercent, type DepositLabelLocale } from "./deposit-labels.i18n";

// buildDepositInvoiceLines (D-23) — l'encaissé (TTC, centimes) devient des lignes de facture d'acompte,
// une par taux de TVA. Fonction pure : aucune I/O, aucun Number sur un montant, pas de Decimal.set().
//
// RÈGLES :
//  - L'encaissé est réparti entre les taux au prorata de leur poids (centimes entiers, plus fort reste).
//  - Par groupe : HT candidat = cible / (1 + taux) arrondi, plus et moins 1 centime ; TTC candidat =
//    HT + TVA arrondie (ROUND_HALF_UP, comme computeVatTotals). On retient la plus petite distance à la
//    cible, puis le HT le plus bas à égalité.
//  - Le reliquat (cible - TTC retenu) est reporté sur le groupe suivant : l'écart total reste <= 1 centime.
//  - gapCents = TTC de la facture - encaissé, tracé en base (D-23).
//  - FRANCHISE / INTRACOM : une seule ligne au taux 0, HT = encaissé, aucun écart.

const AMOUNT_DECIMALS = 2;
const CENTS_PER_UNIT = 100;
const ONE = new Decimal(1);
const ZERO = new Decimal(0);

export interface DepositRateGroup {
  vatRate: number;
  /** Poids de répartition : TTC du groupe en centimes. */
  weight: Decimal;
}

export interface DepositInvoiceLine {
  description: string;
  quantity: "1";
  unitPrice: string;
  vatRate: number;
}

export interface DepositInvoiceBreakdown {
  lines: DepositInvoiceLine[];
  /** TTC de la facture, en centimes (somme des lignes + TVA arrondie par taux). */
  invoiceTtcCents: number;
  /** TTC de la facture moins l'encaissé, en centimes (|écart| <= 1). */
  gapCents: number;
}

/**
 * Libellé de la ligne d'une facture d'acompte : « Acompte sur {titre} », suffixé du taux en régime NORMAL seulement.
 * `locale` : langue de l'organisation à la création (I18N-01), français par défaut ; une ligne déjà stockée n'est jamais réécrite.
 * Partagé par la création (webhook) et la correction du taux d'un brouillon de repli (G-03-10).
 */
export function depositLineLabel(
  projectTitle: string,
  regime: "NORMAL" | "FRANCHISE" | "INTRACOM",
  vatRate: number,
  locale: DepositLabelLocale = "fr",
): string {
  const templates = DEPOSIT_LABELS[locale];
  return regime === "NORMAL" ? templates.depositWithVat(projectTitle, formatRatePercent(vatRate, locale)) : templates.deposit(projectTitle);
}

/**
 * Groupes de taux d'un acompte : poids = TTC du groupe budget, ordre par taux croissant.
 * Sans budget exploitable, un seul groupe au taux de repli.
 */
export function depositRateGroups(budgetLines: readonly BudgetVatLineInput[], fallbackRate: number): DepositRateGroup[] {
  const groups = groupBudgetByRate(budgetLines, true).map((g) => ({ vatRate: g.rate, weight: g.weight }));
  const totalWeight = groups.reduce((acc, g) => acc.plus(g.weight), ZERO);
  if (groups.length === 0 || totalWeight.lte(0)) return [{ vatRate: fallbackRate, weight: ONE }];
  return groups;
}

function roundCents(value: Decimal): Decimal {
  return value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
}

/** TTC en centimes d'un HT en centimes : HT + TVA arrondie au centime, comme computeVatTotals. */
function ttcCentsOf(htCents: Decimal, vatRate: number): Decimal {
  return htCents.plus(roundCents(htCents.mul(vatRate)));
}

/** HT en centimes dont le TTC est le plus proche de la cible ; égalité : le HT le plus bas. */
function nearestHtCents(targetCents: Decimal, vatRate: number): { htCents: Decimal; ttcCents: Decimal } {
  const base = roundCents(targetCents.div(ONE.plus(vatRate)));
  const candidates = [base.minus(1), base, base.plus(1)]
    .map((c) => Decimal.max(c, ZERO))
    .sort((a, b) => a.comparedTo(b));
  let best = { htCents: candidates[0], ttcCents: ttcCentsOf(candidates[0], vatRate) };
  let bestDistance = best.ttcCents.minus(targetCents).abs();
  for (const htCents of candidates.slice(1)) {
    const ttcCents = ttcCentsOf(htCents, vatRate);
    const distance = ttcCents.minus(targetCents).abs();
    if (distance.lt(bestDistance)) {
      best = { htCents, ttcCents };
      bestDistance = distance;
    }
  }
  return best;
}

export function buildDepositInvoiceLines(input: {
  amountCents: number;
  groups: readonly DepositRateGroup[];
  regime: "NORMAL" | "FRANCHISE" | "INTRACOM";
  label: (vatRate: number) => string;
}): DepositInvoiceBreakdown {
  const empty: DepositInvoiceBreakdown = { lines: [], invoiceTtcCents: 0, gapCents: 0 };
  if (input.amountCents <= 0 || input.groups.length === 0) return empty;

  if (input.regime !== "NORMAL") {
    const ht = new Decimal(input.amountCents).div(CENTS_PER_UNIT).toFixed(AMOUNT_DECIMALS);
    return {
      lines: [{ description: input.label(0), quantity: "1", unitPrice: ht, vatRate: 0 }],
      invoiceTtcCents: input.amountCents,
      gapCents: 0,
    };
  }

  const shares = allocateCentsLargestRemainder(
    input.amountCents,
    input.groups.map((g) => g.weight),
  );
  if (shares.length === 0) return empty;

  const lines: DepositInvoiceLine[] = [];
  let carry = ZERO;
  let invoiceTtc = ZERO;
  input.groups.forEach((group, i) => {
    const target = shares[i].plus(carry);
    const { htCents, ttcCents } = nearestHtCents(target, group.vatRate);
    carry = target.minus(ttcCents);
    if (htCents.lte(0)) return;
    invoiceTtc = invoiceTtc.plus(ttcCents);
    lines.push({
      description: input.label(group.vatRate),
      quantity: "1",
      unitPrice: htCents.div(CENTS_PER_UNIT).toFixed(AMOUNT_DECIMALS),
      vatRate: group.vatRate,
    });
  });

  return {
    lines,
    invoiceTtcCents: invoiceTtc.toNumber(),
    gapCents: invoiceTtc.minus(input.amountCents).toNumber(),
  };
}
