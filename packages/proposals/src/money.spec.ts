import { describe, expect, it } from "vitest";
import { computeVatTotals } from "@kessel/shared";
import { grandTotal, lineTotal } from "./money";

// Money math PUR (decimal.js) — PROP-03. Entrées/sorties en string (Decimal->string au boundary).
// Prouve l'absence de dérive float IEEE-754 (0.1 + 0.2 !== 0.3 en number JS) et le format 2 décimales.

describe("lineTotal", () => {
  it("3 × 12.35 = 37.05 (pas de dérive float)", () => {
    expect(lineTotal("3", "12.35")).toBe("37.05");
  });

  it("0.5 × 800 = 400.00 (quantité décimale, format 2 décimales)", () => {
    expect(lineTotal("0.5", "800")).toBe("400.00");
  });

  it("1 × 0 = 0.00", () => {
    expect(lineTotal("1", "0")).toBe("0.00");
  });
});

describe("grandTotal", () => {
  it("somme sans dérive IEEE-754 : 37.05 + 0.10 + 0.20 = 37.35", () => {
    const total = grandTotal(
      [
        { quantity: "3", unitPrice: "12.35", vatRate: "0.2000" },
        { quantity: "1", unitPrice: "0.1", vatRate: "0.2000" },
        { quantity: "1", unitPrice: "0.2", vatRate: "0.2000" },
      ],
      "NORMAL",
    );
    expect(total).toBe("37.35");
  });

  it("liste vide -> 0.00", () => {
    expect(grandTotal([], "NORMAL")).toBe("0.00");
  });

  it("plusieurs lignes avec quantités décimales", () => {
    // 0.5*800 + 2*150 = 400 + 300 = 700.00
    const total = grandTotal(
      [
        { quantity: "0.5", unitPrice: "800", vatRate: "0.2000" },
        { quantity: "2", unitPrice: "150", vatRate: "0.2000" },
      ],
      "NORMAL",
    );
    expect(total).toBe("700.00");
  });
});

// CR-01 / D-GAP-04 : le Total du devis suit la règle de la facture (HT = Σ bases par taux arrondies en NORMAL).
describe("grandTotal — CR-01 : même règle que la facture (D-GAP-04)", () => {
  const cr01 = [
    { quantity: "0.25", unitPrice: "33.33", vatRate: "0.2000" },
    { quantity: "0.25", unitPrice: "33.33", vatRate: "0.0550" },
  ];

  it("NORMAL 0.25 x 33.33 à 20 % + 5,5 % -> 16.66 == computeVatTotals().ht", () => {
    const expected = computeVatTotals(
      cr01.map((l) => ({ ...l, vatRate: Number(l.vatRate) })),
      "NORMAL",
    ).ht;
    expect(grandTotal(cr01, "NORMAL")).toBe("16.66");
    expect(grandTotal(cr01, "NORMAL")).toBe(expected);
  });

  it("FRANCHISE -> 16.67 (arrondi de la somme exacte, inchangé)", () => {
    expect(grandTotal(cr01, "FRANCHISE")).toBe("16.67");
  });

  it("INTRACOM -> 16.67 (arrondi de la somme exacte, inchangé)", () => {
    expect(grandTotal(cr01, "INTRACOM")).toBe("16.67");
  });

  it("accepte un vatRate numérique", () => {
    expect(grandTotal([{ quantity: "1", unitPrice: "10", vatRate: 0.2 }], "NORMAL")).toBe("10.00");
  });
});
