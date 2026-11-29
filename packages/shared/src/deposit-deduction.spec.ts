import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { allocateCentsLargestRemainder, groupBudgetByRate, type BudgetVatLineInput } from "./deposit-deduction";

// Briques de répartition par taux partagées par la facture d'acompte et la reprise (D-09, D-23). Fonctions pures.

const MULTI_BUDGET: BudgetVatLineInput[] = [
  { quantity: "1", unitPrice: "600.00", vatRate: 0.2 },
  { quantity: "1", unitPrice: "400.00", vatRate: 0.1 },
];

describe("allocateCentsLargestRemainder", () => {
  it("propriété : Σ parts == total exactement (plus fort reste), parts entières et positives", () => {
    for (const total of [1, 7, 30000, 99999, 123457]) {
      const parts = allocateCentsLargestRemainder(total, [new Decimal(720), new Decimal(440), new Decimal(33.33)]);
      expect(parts.reduce((acc, p) => acc.plus(p), new Decimal(0)).toNumber()).toBe(total);
      expect(parts.every((p) => p.isInteger() && p.gte(0))).toBe(true);
    }
  });

  it("répartition au prorata des poids (720 / 440)", () => {
    const parts = allocateCentsLargestRemainder(23200, [new Decimal(720), new Decimal(440)]);
    expect(parts.map((p) => p.toNumber())).toEqual([14400, 8800]);
  });

  it("égalité de restes : le premier index l'emporte", () => {
    const parts = allocateCentsLargestRemainder(1, [new Decimal(1), new Decimal(1)]);
    expect(parts.map((p) => p.toNumber())).toEqual([1, 0]);
  });

  it("poids vides ou nuls : aucune part", () => {
    expect(allocateCentsLargestRemainder(100, [])).toEqual([]);
    expect(allocateCentsLargestRemainder(100, [new Decimal(0)])).toEqual([]);
  });
});

describe("groupBudgetByRate", () => {
  it("un groupe par taux, taux croissants, poids = TTC en centimes quand les paiements sont en TTC", () => {
    const groups = groupBudgetByRate(MULTI_BUDGET, true);

    expect(groups.map((g) => g.rate)).toEqual([0.1, 0.2]);
    expect(groups.map((g) => g.remainingHt.toFixed(2))).toEqual(["400.00", "600.00"]);
    expect(groups.map((g) => g.weight.toFixed(0))).toEqual(["44000", "72000"]);
  });

  it("paymentsAreTtc faux : poids = HT, sans multiplication par (1 + taux)", () => {
    const groups = groupBudgetByRate(MULTI_BUDGET, false);

    expect(groups.map((g) => g.weight.toFixed(0))).toEqual(["40000", "60000"]);
  });

  it("lignes d'un même taux regroupées, quel que soit l'ordre d'entrée", () => {
    const groups = groupBudgetByRate(
      [
        { quantity: "2", unitPrice: "50.00", vatRate: 0.2 },
        { quantity: "1", unitPrice: "20.00", vatRate: 0.2 },
      ],
      true,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0].remainingHt.toFixed(2)).toBe("120.00");
  });

  it("aucune ligne budget : aucun groupe", () => {
    expect(groupBudgetByRate([], true)).toEqual([]);
  });
});
