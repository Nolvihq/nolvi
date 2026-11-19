import Decimal from "decimal.js";

// Briques de répartition d'un encaissé entre les taux de TVA du budget, partagées par la facture d'acompte
// (deposit-invoice.ts) et la reprise (deposit-reprise.ts). Fonctions pures : aucune I/O.
//
// RÈGLES :
//  - Les paiements sont en TTC quand le snapshot budget porte ttcTotal (WR-01), sinon en HT :
//    paymentsAreTtc=false => aucune division par (1+r) (Pitfall 2).
//  - Un encaissé se répartit entre les groupes de taux au prorata de leur TTC, en centimes entiers
//    (méthode du plus fort reste : somme exacte).
//
// Pas de Decimal.set() global : chaque arrondi est explicite. Aucun Number sur un montant.

export type BudgetVatLineInput = {
  quantity: string;
  unitPrice: string;
  /** Taux déjà résolu par resolveLineVatRate (0 hors régime NORMAL). */
  vatRate: number;
};

const AMOUNT_DECIMALS = 2;

/**
 * Répartit `totalCents` entre des poids en centimes entiers, somme exacte (plus fort reste).
 * Égalité de restes : le premier index l'emporte (résultat déterministe).
 * @returns Parts en centimes entiers (Decimal), Σ == totalCents ; [] si poids vides ou nuls.
 */
export function allocateCentsLargestRemainder(totalCents: number, weights: readonly Decimal[]): Decimal[] {
  const sumWeights = weights.reduce((acc, w) => acc.plus(w), new Decimal(0));
  if (weights.length === 0 || sumWeights.lte(0)) return [];

  const total = new Decimal(totalCents);
  const exact = weights.map((w) => total.mul(w).div(sumWeights));
  const floors = exact.map((e) => e.toDecimalPlaces(0, Decimal.ROUND_DOWN));
  const leftover = total.minus(floors.reduce((acc, f) => acc.plus(f), new Decimal(0)));

  const byRemainderDesc = exact
    .map((e, index) => ({ index, remainder: e.minus(floors[index]) }))
    .sort((a, b) => b.remainder.comparedTo(a.remainder) || a.index - b.index);

  const parts = [...floors];
  for (let i = 0; leftover.gt(i); i++) {
    const { index } = byRemainderDesc[i];
    parts[index] = parts[index].plus(1);
  }
  return parts;
}

export type RateGroup = { rate: number; remainingHt: Decimal; weight: Decimal };

export function groupBudgetByRate(budgetLines: readonly BudgetVatLineInput[], paymentsAreTtc: boolean): RateGroup[] {
  const htByRate = new Map<number, Decimal>();
  for (const l of budgetLines) {
    const lineHt = new Decimal(l.quantity).mul(new Decimal(l.unitPrice));
    htByRate.set(l.vatRate, (htByRate.get(l.vatRate) ?? new Decimal(0)).plus(lineHt));
  }
  // Ordre par taux croissant : sortie reproductible quel que soit l'ordre des lignes budget.
  return [...htByRate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rate, ht]) => {
      const groupHt = ht.toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP);
      const groupTtc = paymentsAreTtc ? groupHt.mul(new Decimal(1).plus(rate)) : groupHt;
      return { rate, remainingHt: groupHt, weight: groupTtc.mul(100) };
    });
}
