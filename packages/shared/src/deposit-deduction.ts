import Decimal from "decimal.js";

// buildDepositDeductionLines (D-11) — déduction des acomptes/soldes v1.1 (Payment DEPOSIT|BALANCE PAID)
// sur la facture de budget. Fonction pure : aucune I/O, l'appelant (createDraft) fournit les paiements
// déjà filtrés (PAID, projet) et la date d'encaissement (parisToday(payment.updatedAt), A2).
//
// RÈGLES :
//  - Convention Factur-X / EN16931 (BR-27) : quantité -1, prix unitaire TOUJOURS positif. Jamais de
//    prix négatif. Même convention que l'avoir (credit-note.service.ts).
//  - Les paiements sont en TTC quand le snapshot budget porte ttcTotal (WR-01), sinon en HT :
//    paymentsAreTtc=false => aucune division par (1+r) (Pitfall 2).
//  - TTC -> HT par groupe de taux : le paiement est réparti entre les groupes au prorata de leur TTC
//    (centimes entiers, méthode du plus fort reste : somme exacte), puis HT = part / (1+r),
//    ROUND_HALF_UP à 2 décimales.
//  - Plafonnement : le HT déduit d'un groupe ne dépasse jamais son HT restant (jamais de groupe négatif).
//  - Une ligne par paiement et par groupe de taux ; une part nulle (0.00) ne produit pas de ligne.
//  - Écart de centime accepté : |écart| <= 0.01 entre (budget TTC - paiements) et le TTC de la facture,
//    dû à l'arrondi HT par groupe.
//  - Limite connue A5 : Kessel n'émet pas de facture d'acompte pour les paiements Stripe v1.1, le libellé
//    ne référence donc aucun numéro de facture d'acompte.
//
// Pas de Decimal.set() global : chaque arrondi est explicite. Aucun Number sur un montant.

export type DepositPaymentInput = {
  kind: "DEPOSIT" | "BALANCE";
  amountCents: number;
  /** Date d'encaissement YYYY-MM-DD (Europe/Paris), calculée par l'appelant. */
  paidOn: string;
};

export type BudgetVatLineInput = {
  quantity: string;
  unitPrice: string;
  /** Taux déjà résolu par resolveLineVatRate (0 hors régime NORMAL). */
  vatRate: number;
};

export type DepositDeductionLine = {
  description: string;
  quantity: "-1";
  unitPrice: string;
  vatRate: number;
};

const DEPOSIT_LABEL = "Acompte déjà versé";
const BALANCE_LABEL = "Solde déjà versé";
const DEDUCTION_QUANTITY = "-1";
const YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const AMOUNT_DECIMALS = 2;

function formatPaidOn(paidOn: string): string {
  const m = YMD_PATTERN.exec(paidOn);
  if (!m) throw new Error(`paidOn invalide (YYYY-MM-DD attendu) : ${paidOn}`);
  return `${m[3]}/${m[2]}/${m[1]}`;
}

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

export function buildDepositDeductionLines(input: {
  budgetLines: readonly BudgetVatLineInput[];
  payments: readonly DepositPaymentInput[];
  paymentsAreTtc: boolean;
}): DepositDeductionLine[] {
  const groups = groupBudgetByRate(input.budgetLines, input.paymentsAreTtc);
  const result: DepositDeductionLine[] = [];

  for (const payment of input.payments) {
    if (payment.amountCents <= 0) continue;
    const label = payment.kind === "DEPOSIT" ? DEPOSIT_LABEL : BALANCE_LABEL;
    const description = `${label} (${formatPaidOn(payment.paidOn)})`;
    const shares = allocateCentsLargestRemainder(
      payment.amountCents,
      groups.map((g) => g.weight),
    );

    groups.forEach((group, i) => {
      if (!shares[i]) return;
      const share = shares[i].div(100);
      const rawHt = input.paymentsAreTtc ? share.div(new Decimal(1).plus(group.rate)) : share;
      const rounded = rawHt.toDecimalPlaces(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP);
      const ht = Decimal.min(rounded, group.remainingHt);
      if (ht.lte(0)) return;
      group.remainingHt = group.remainingHt.minus(ht);
      result.push({
        description,
        quantity: DEDUCTION_QUANTITY,
        unitPrice: ht.toFixed(AMOUNT_DECIMALS),
        vatRate: group.rate,
      });
    });
  }
  return result;
}
