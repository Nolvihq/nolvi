import Decimal from "decimal.js";

// Pas de Decimal.set() global (mutation partagée = smell) : chaque calcul passe son arrondi
// explicitement (toDecimalPlaces(2, ROUND_HALF_UP)). L'arrondi ne dépend jamais d'un état global.

/**
 * TVA d'un groupe de lignes de même taux. Arrondi sur la somme du groupe (pas ligne par ligne), ROUND_HALF_UP.
 * @param lineBase - Montant unitaire HT d'une ligne
 * @param rate - Taux de TVA (ex. 0.20 pour 20%)
 * @param n - Nombre de lignes du groupe
 * @returns TVA totale du groupe, string toFixed(2).
 */
export function computeVat(
  lineBase: number | string | Decimal,
  rate: number | string | Decimal,
  n: number,
): string {
  return new Decimal(lineBase).mul(n).mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

// === TVA par régime (TVA-02/03/04) ===

export interface VatLine {
  unitPrice: string | number | Decimal;
  quantity: string | number | Decimal;
  vatRate: number; // ex. 0.20 pour 20%, 0.055 pour 5.5%
}

export interface VatTotals {
  ht: string;                              // "99.99"
  // [{ rate: 20, amount: "20.00", base: "100.00" }] — taux en %, base = HT du groupe (BT-116, NORMAL seul)
  tva: { rate: number; amount: string; base: string }[];
  ttc: string;                             // "119.99"
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM";
  legalMention: string | null;
}

/**
 * Calcule les totaux TVA d'un ensemble de lignes selon le régime de l'org.
 * ROUND_HALF_UP sur la somme de chaque groupe de taux (anti-dérive de centime).
 * NORMAL : ht = Σ des bases par taux arrondies (D-GAP-01) — garantit Σ base == ht
 * (BT-109 == Σ BT-116), ttc = ht + Σ TVA. FRANCHISE / INTRACOM : ht = arrondi de la somme exacte.
 * @param lines - Lignes de devis avec unitPrice, quantity, vatRate
 * @param regime - Régime TVA de l'organisation
 */
export function computeVatTotals(
  lines: VatLine[],
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM",
): VatTotals {
  // FRANCHISE / INTRACOM : HT = arrondi de la somme exacte des lineTotals (sans arrondi intermédiaire).
  // NORMAL ne l'utilise pas : son HT est la somme des bases par taux arrondies (voir plus bas).
  const exactHt = lines
    .reduce(
      (acc, l) =>
        acc.plus(new Decimal(l.unitPrice.toString()).mul(new Decimal(l.quantity.toString()))),
      new Decimal(0),
    )
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  if (regime === "FRANCHISE") {
    return {
      ht: exactHt.toFixed(2),
      tva: [],
      ttc: exactHt.toFixed(2),
      regime,
      legalMention: "Article 293B du CGI — TVA non applicable",
    };
  }

  if (regime === "INTRACOM") {
    return {
      ht: exactHt.toFixed(2),
      tva: [],
      ttc: exactHt.toFixed(2),
      regime,
      legalMention: "Autoliquidation — TVA due par le preneur",
    };
  }

  // NORMAL : grouper par taux, computeVat par groupe (ROUND_HALF_UP sur la somme, jamais ligne par ligne)
  const rateMap = new Map<number, Decimal>();
  for (const l of lines) {
    const rate = Number(l.vatRate);
    const lineHt = new Decimal(l.unitPrice.toString()).mul(new Decimal(l.quantity.toString()));
    rateMap.set(rate, (rateMap.get(rate) ?? new Decimal(0)).plus(lineHt));
  }

  const tva: { rate: number; amount: string; base: string }[] = [];
  let totalTva = new Decimal(0);
  // D-GAP-01 : HT = Σ des bases par taux arrondies (et non l'arrondi de la somme exacte), sinon
  // Σ base != ht d'un centime sur un multi-taux à fractions (CR-01 -> BR-CO-10 permanent).
  let ht = new Decimal(0);

  for (const [rate, groupHt] of rateMap) {
    const vatAmount = groupHt.mul(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const base = groupHt.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    tva.push({
      rate: rate * 100,
      amount: vatAmount.toFixed(2),
      base: base.toFixed(2),
    });
    totalTva = totalTva.plus(vatAmount);
    ht = ht.plus(base);
  }

  const ttc = ht.plus(totalTva).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  // Ordre déterministe par taux croissant : rateMap itère en ordre d'insertion (dépend de l'ordre
  // des lignes), ce qui rendrait tva[] non reproductible entre l'émission API et la régénération PDF.
  tva.sort((a, b) => a.rate - b.rate);

  return { ht: ht.toFixed(2), tva, ttc: ttc.toFixed(2), regime, legalMention: null };
}

/**
 * Taux de TVA effectif d'une ligne de facture (D-06/D-07/D-08, décision A4).
 * Hors régime NORMAL (franchise, autoliquidation) le taux est forcé à 0, lignes BUDGET comprises :
 * computeVatTotals ignore déjà le taux, on aligne le taux porté par la ligne (PDF / Factur-X).
 * Sous NORMAL : taux de la ligne (snapshot devis, D-06) ou, à défaut, taux par défaut de l'org (D-07).
 * Number est autorisé ici : c'est un taux, jamais un montant.
 * @param regime - Régime TVA de l'organisation
 * @param lineRate - Taux de la ligne (ex. "0.1") ; absent sur les anciens snapshots budget
 * @param orgDefault - Taux par défaut de l'org (Organization.defaultVatRate)
 */
export function resolveLineVatRate(
  regime: "FRANCHISE" | "NORMAL" | "INTRACOM",
  lineRate: string | number | null | undefined,
  orgDefault: string | number,
): number {
  if (regime !== "NORMAL") return 0;
  return Number(lineRate ?? orgDefault);
}

/**
 * Négation exacte d'un snapshot TVA figé (avoir, INV-09) : chaque montant (ht, ttc, amount, base) est
 * l'opposé de l'original, sans aucun recalcul. Taux, régime et mention légale sont recopiés tels quels.
 * Decimal.toFixed sur zéro donne "0.00" (jamais "-0.00").
 * @param totals - Snapshot figé de la facture d'origine
 * @returns Snapshot négaté, mêmes clés et même ordre de tva[]
 */
export function negateVatTotals(totals: VatTotals): VatTotals {
  const negate = (amount: string): string => new Decimal(amount).negated().toFixed(2);
  return {
    ht: negate(totals.ht),
    // base absente des snapshots émis avant l'ajout de BT-116 (Phase 2) : on ne l'invente pas.
    tva: totals.tva.map((t) => ({
      rate: t.rate,
      amount: negate(t.amount),
      ...(t.base != null ? { base: negate(t.base) } : {}),
    })) as VatTotals["tva"],
    ttc: negate(totals.ttc),
    regime: totals.regime,
    legalMention: totals.legalMention,
  };
}
