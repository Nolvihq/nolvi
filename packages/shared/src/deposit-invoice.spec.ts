import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { computeVatTotals } from "./vat";
import type { BudgetVatLineInput } from "./deposit-deduction";
import {
  buildDepositInvoiceLines,
  depositLineLabel,
  depositRateGroups,
  type DepositInvoiceBreakdown,
  type DepositRateGroup,
} from "./deposit-invoice";

// D-23 : l'encaissé (TTC) devient des lignes de facture d'acompte, une par taux. Le HT retenu est celui
// dont le TTC est le plus proche de l'encaissé ; l'écart (TTC facture - encaissé) est tracé. Fonction pure.

const label = (vatRate: number): string => `Acompte (TVA ${vatRate})`;
const group = (vatRate: number, weight = 1): DepositRateGroup => ({ vatRate, weight: new Decimal(weight) });
const RATES = [0.2, 0.1, 0.055, 0.021];

function build(amountCents: number, groups: DepositRateGroup[], regime: "NORMAL" | "FRANCHISE" | "INTRACOM" = "NORMAL") {
  return buildDepositInvoiceLines({ amountCents, groups, regime, label });
}

function recomputedTtcCents(b: DepositInvoiceBreakdown): Decimal {
  const totals = computeVatTotals(b.lines, "NORMAL");
  return new Decimal(totals.ttc).mul(100);
}

describe("buildDepositInvoiceLines — D-23", () => {
  it("12000 centimes à 20 % : HT 100.00, écart 0", () => {
    const r = build(12000, [group(0.2)]);
    expect(r.lines).toEqual([{ description: label(0.2), quantity: "1", unitPrice: "100.00", vatRate: 0.2 }]);
    expect(r.invoiceTtcCents).toBe(12000);
    expect(r.gapCents).toBe(0);
  });

  it("10001 centimes à 20 % : HT 83.34, TVA 16.67, TTC 100.01", () => {
    const r = build(10001, [group(0.2)]);
    expect(r.lines[0].unitPrice).toBe("83.34");
    expect(computeVatTotals(r.lines, "NORMAL").tva[0].amount).toBe("16.67");
    expect(r.invoiceTtcCents).toBe(10001);
    expect(r.gapCents).toBe(0);
  });

  it.each(RATES)("mono-taux %s, 1 à 20000 centimes : écart borné à 1, TTC recalculé identique", (rate) => {
    for (let cents = 1; cents <= 20000; cents++) {
      const r = build(cents, [group(rate)]);
      expect(Math.abs(r.gapCents)).toBeLessThanOrEqual(1);
      expect(r.gapCents).toBe(r.invoiceTtcCents - cents);
      expect(recomputedTtcCents(r).toNumber()).toBe(r.invoiceTtcCents);
    }
  });

  it("deux taux 20 % et 5,5 %, 1 à 5000 centimes : écart borné à 1, jamais 2", () => {
    for (let cents = 1; cents <= 5000; cents++) {
      const r = build(cents, [group(0.055, 3), group(0.2, 7)]);
      expect(Math.abs(r.gapCents)).toBeLessThanOrEqual(1);
      expect(r.lines.length).toBeLessThanOrEqual(2);
      expect(recomputedTtcCents(r).toNumber()).toBe(r.invoiceTtcCents);
    }
  });

  it("deux taux : une ligne par groupe à part non nulle, reliquat reporté au suivant", () => {
    const r = build(12000, [group(0.055, 1), group(0.2, 1)]);
    expect(r.lines.map((l) => l.vatRate)).toEqual([0.055, 0.2]);
    expect(Math.abs(r.gapCents)).toBeLessThanOrEqual(1);
  });

  it("retient le TTC le plus proche : à égalité de distance, le HT le plus bas", () => {
    // 20 % : HT 0.02 -> TTC 0.02 ; HT 0.03 -> TTC 0.04 ; cible 3 centimes = égalité de distance (1 et 1).
    const r = build(3, [group(0.2)]);
    expect(r.lines[0].unitPrice).toBe("0.02");
    expect(r.invoiceTtcCents).toBe(2);
    expect(r.gapCents).toBe(-1);
  });

  it("le HT retenu est optimal : aucun autre HT n'a un TTC plus proche (1 à 1000 centimes à 20 %)", () => {
    const ttcOf = (htCents: number): number => htCents + new Decimal(htCents).mul(0.2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    for (let cents = 1; cents <= 1000; cents++) {
      const r = build(cents, [group(0.2)]);
      const chosenHt = new Decimal(r.lines[0].unitPrice).mul(100).toNumber();
      let bestDistance = Infinity;
      let lowestBest = 0;
      for (let ht = Math.floor(cents / 2); ht <= cents; ht++) {
        const d = Math.abs(ttcOf(ht) - cents);
        if (d < bestDistance) {
          bestDistance = d;
          lowestBest = ht;
        }
      }
      expect(chosenHt).toBe(lowestBest);
    }
  });

  it("seuil : 1 centime à 20 % donne HT 0.01, TVA 0.00, écart 0", () => {
    const r = build(1, [group(0.2)]);
    expect(r.lines).toEqual([{ description: label(0.2), quantity: "1", unitPrice: "0.01", vatRate: 0.2 }]);
    expect(computeVatTotals(r.lines, "NORMAL").tva[0].amount).toBe("0.00");
    expect(r.invoiceTtcCents).toBe(1);
    expect(r.gapCents).toBe(0);
  });

  it.each([0, -1, -12000])("montant %i : aucune ligne", (amount) => {
    const r = build(amount, [group(0.2)]);
    expect(r.lines).toEqual([]);
    expect(r.invoiceTtcCents).toBe(0);
    expect(r.gapCents).toBe(0);
  });

  it("groupes vides : aucune ligne", () => {
    expect(build(12000, []).lines).toEqual([]);
  });

  it.each(["FRANCHISE", "INTRACOM"] as const)("%s : une ligne au taux 0, HT = encaissé, écart 0", (regime) => {
    const r = build(12345, [group(0.2, 3), group(0.1, 1)], regime);
    expect(r.lines).toEqual([{ description: label(0), quantity: "1", unitPrice: "123.45", vatRate: 0 }]);
    expect(r.invoiceTtcCents).toBe(12345);
    expect(r.gapCents).toBe(0);
  });

  it("est déterministe : deux appels identiques donnent le même résultat", () => {
    const groups = [group(0.055, 3), group(0.2, 7)];
    expect(build(7777, groups)).toEqual(build(7777, groups));
  });
});

describe("depositRateGroups", () => {
  const lines: BudgetVatLineInput[] = [
    { quantity: "1", unitPrice: "400.00", vatRate: 0.2 },
    { quantity: "1", unitPrice: "600.00", vatRate: 0.1 },
  ];

  it("sans ligne : un groupe au taux de repli", () => {
    const groups = depositRateGroups([], 0.2);
    expect(groups).toHaveLength(1);
    expect(groups[0].vatRate).toBe(0.2);
    expect(groups[0].weight.gt(0)).toBe(true);
  });

  it("trie par taux croissant, poids = TTC du groupe en centimes", () => {
    const groups = depositRateGroups(lines, 0.2);
    expect(groups.map((g) => g.vatRate)).toEqual([0.1, 0.2]);
    expect(groups.map((g) => g.weight.toString())).toEqual(["66000", "48000"]);
  });

  it("budget nul : retombe sur le taux de repli", () => {
    const groups = depositRateGroups([{ quantity: "1", unitPrice: "0.00", vatRate: 0.1 }], 0.055);
    expect(groups.map((g) => g.vatRate)).toEqual([0.055]);
  });
});

describe("depositLineLabel", () => {
  it("régime NORMAL : titre du projet suivi du taux en pourcentage", () => {
    expect(depositLineLabel("Refonte du site", "NORMAL", 0.2)).toBe("Acompte sur Refonte du site (TVA 20 %)");
    expect(depositLineLabel("Refonte du site", "NORMAL", 0.055)).toBe("Acompte sur Refonte du site (TVA 5,5 %)");
  });

  it("FRANCHISE et INTRACOM : titre seul, sans mention de TVA", () => {
    expect(depositLineLabel("Refonte du site", "FRANCHISE", 0)).toBe("Acompte sur Refonte du site");
    expect(depositLineLabel("Refonte du site", "INTRACOM", 0)).toBe("Acompte sur Refonte du site");
  });

  it("fr explicite : identique à l'absence de langue", () => {
    expect(depositLineLabel("Refonte du site", "NORMAL", 0.055, "fr")).toBe(depositLineLabel("Refonte du site", "NORMAL", 0.055));
  });

  it("en, régime NORMAL : « Deposit for … (VAT 20%) », décimale à point", () => {
    expect(depositLineLabel("Site", "NORMAL", 0.2, "en")).toBe("Deposit for Site (VAT 20%)");
    expect(depositLineLabel("Site", "NORMAL", 0.055, "en")).toBe("Deposit for Site (VAT 5.5%)");
  });

  it("en, FRANCHISE et INTRACOM : titre seul", () => {
    expect(depositLineLabel("Site", "FRANCHISE", 0, "en")).toBe("Deposit for Site");
    expect(depositLineLabel("Site", "INTRACOM", 0, "en")).toBe("Deposit for Site");
  });
});
