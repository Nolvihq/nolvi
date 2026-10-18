import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { computeVat, computeVatTotals, negateVatTotals, resolveLineVatRate } from "./vat";

// Wave 0 — RED stubs. vat.ts n'existe pas encore → ces tests DOIVENT échouer.
// L'implémentation est livrée en Wave 1, plan 03.

describe("computeVat — ROUND_HALF_UP par groupe", () => {
  it('computeVat(33.33, 0.20, 3) === "20.00" (33.33×3×0.20=19.998 → 20.00)', () => {
    // Arrange
    const lineBase = 33.33;
    const rate = 0.20;
    const n = 3;
    // Act
    const result = computeVat(lineBase, rate, n);
    // Assert
    expect(result).toBe("20.00");
  });

  it('computeVat(100, 0.20, 1) === "20.00"', () => {
    expect(computeVat(100, 0.20, 1)).toBe("20.00");
  });

  it('computeVat(33.33, 0.20, 1) === "6.67" (6.666 ROUND_HALF_UP → 6.67)', () => {
    expect(computeVat(33.33, 0.20, 1)).toBe("6.67");
  });

  it('computeVat("50", "0.055", 2) === "5.50" (taux réduit string inputs)', () => {
    expect(computeVat("50", "0.055", 2)).toBe("5.50");
  });
});

// RED — computeVatTotals n'existe pas encore (Wave 1, Plan 03).
// Ces tests DOIVENT échouer avec "computeVatTotals is not a function" ou import error.
// NE PAS implémenter computeVatTotals ici — c'est Plan 03.

describe("computeVatTotals — régimes TVA + calcul par groupe", () => {
  // Cas de référence légal : 3 lignes 33,33 € @20% → HT 99.99 / TVA 20.00 / TTC 119.99
  // Arrondi sur la SOMME du groupe (99.99 × 0.20 = 19.998 → ROUND_HALF_UP → 20.00),
  // pas ligne par ligne (3 × 6.67 = 20.01 — dérive de centime interdite).
  it("NORMAL 3×33.33@20% → ht:99.99, tva:[{rate:20,amount:20.00}], ttc:119.99, legalMention:null", () => {
    // Arrange
    const lines = [
      { unitPrice: 33.33, quantity: 1, vatRate: 0.20 },
      { unitPrice: 33.33, quantity: 1, vatRate: 0.20 },
      { unitPrice: 33.33, quantity: 1, vatRate: 0.20 },
    ];
    // Act
    const result = computeVatTotals(lines, "NORMAL");
    // Assert
    expect(result.ht).toBe("99.99");
    expect(result.tva).toEqual([{ rate: 20, amount: "20.00", base: "99.99" }]);
    expect(result.ttc).toBe("119.99");
    expect(result.legalMention).toBeNull();
  });

  it("FRANCHISE → tva:[], ttc===ht, legalMention: 'Article 293B du CGI — TVA non applicable'", () => {
    // Arrange
    const lines = [{ unitPrice: 100, quantity: 1, vatRate: 0.20 }];
    // Act
    const result = computeVatTotals(lines, "FRANCHISE");
    // Assert
    expect(result.tva).toEqual([]);
    expect(result.ttc).toBe(result.ht);
    expect(result.legalMention).toBe("Article 293B du CGI — TVA non applicable");
  });

  it("INTRACOM → tva:[], ttc===ht, legalMention: 'Autoliquidation — TVA due par le preneur'", () => {
    // Arrange
    const lines = [{ unitPrice: 500, quantity: 2, vatRate: 0.20 }];
    // Act
    const result = computeVatTotals(lines, "INTRACOM");
    // Assert
    expect(result.tva).toEqual([]);
    expect(result.ttc).toBe(result.ht);
    expect(result.legalMention).toBe("Autoliquidation — TVA due par le preneur");
  });

  it("NORMAL lignes à 2 taux distincts (0.20 et 0.055) → 2 entrées tva, arrondies par groupe", () => {
    // Arrange — 2 groupes : 100€ @20% + 200€ @5.5%
    const lines = [
      { unitPrice: 100, quantity: 1, vatRate: 0.20 },
      { unitPrice: 200, quantity: 1, vatRate: 0.055 },
    ];
    // Act
    const result = computeVatTotals(lines, "NORMAL");
    // Assert — 2 entrées tva distinctes
    expect(result.tva).toHaveLength(2);
    // Groupe 20% : 100 × 0.20 = 20.00
    const tva20 = result.tva.find((t) => t.rate === 20);
    expect(tva20?.amount).toBe("20.00");
    // Groupe 5.5% : 200 × 0.055 = 11.00
    const tva55 = result.tva.find((t) => t.rate === 5.5);
    expect(tva55?.amount).toBe("11.00");
    expect(result.legalMention).toBeNull();
  });
});

describe("computeVatTotals — base HT par taux (BT-116, FX-02)", () => {
  it("NORMAL 5×19.99@20% → tva:[{rate:20, amount:19.99, base:99.95}]", () => {
    const lines = Array.from({ length: 5 }, () => ({ unitPrice: 19.99, quantity: 1, vatRate: 0.2 }));
    const result = computeVatTotals(lines, "NORMAL");
    expect(result.tva).toEqual([{ rate: 20, amount: "19.99", base: "99.95" }]);
  });

  it("NORMAL multi-taux → chaque entrée porte sa base, Σ base == ht", () => {
    const lines = [
      { unitPrice: 100, quantity: 1, vatRate: 0.2 },
      { unitPrice: 200, quantity: 1, vatRate: 0.055 },
      { unitPrice: 50, quantity: 2, vatRate: 0.2 },
    ];
    const result = computeVatTotals(lines, "NORMAL");
    expect(result.tva).toEqual([
      { rate: 5.5, amount: "11.00", base: "200.00" },
      { rate: 20, amount: "40.00", base: "200.00" },
    ]);
    const sum = result.tva.reduce((acc, t) => acc + Number(t.base), 0);
    expect(sum.toFixed(2)).toBe(result.ht);
  });

  it("FRANCHISE / INTRACOM → tva reste vide (pas de groupe par taux)", () => {
    const lines = [{ unitPrice: 100, quantity: 1, vatRate: 0.2 }];
    expect(computeVatTotals(lines, "FRANCHISE").tva).toEqual([]);
    expect(computeVatTotals(lines, "INTRACOM").tva).toEqual([]);
  });
});

// CR-01 (D-GAP-01) : en NORMAL, ht = Σ des bases par taux arrondies => Σ base == ht par construction
// (BT-109 == Σ BT-116). Cas de non-regression D-GAP-02 : 0.25 x 33.33 a 20 % et 5,5 %.
describe("computeVatTotals — CR-01 : HT = Σ des bases par taux arrondies (D-GAP-01)", () => {
  const cr01Lines = [
    { unitPrice: "33.33", quantity: "0.25", vatRate: 0.2 },
    { unitPrice: "33.33", quantity: "0.25", vatRate: 0.055 },
  ];

  it("NORMAL 0.25x33.33 @20% + @5.5% -> ht:16.66, bases 8.33+8.33, ttc:18.79", () => {
    // Arrange / Act
    const result = computeVatTotals(cr01Lines, "NORMAL");
    // Assert
    expect(result.ht).toBe("16.66");
    expect(result.tva).toEqual([
      { rate: 5.5, amount: "0.46", base: "8.33" },
      { rate: 20, amount: "1.67", base: "8.33" },
    ]);
    expect(result.ttc).toBe("18.79");
    expect(result.legalMention).toBeNull();
  });

  it("NORMAL CR-01 : Σ base == ht et ttc == ht + Σ TVA", () => {
    // Arrange / Act
    const result = computeVatTotals(cr01Lines, "NORMAL");
    // Assert
    const sumBases = result.tva.reduce((acc, t) => acc.plus(t.base), new Decimal(0));
    const sumVat = result.tva.reduce((acc, t) => acc.plus(t.amount), new Decimal(0));
    expect(sumBases.toFixed(2)).toBe(result.ht);
    expect(new Decimal(result.ht).plus(sumVat).toFixed(2)).toBe(result.ttc);
  });

  it("NORMAL mono-taux a fractions inchange : 3 x 0.335 @20% -> ht:1.01", () => {
    // Arrange
    const lines = Array.from({ length: 3 }, () => ({ unitPrice: "0.335", quantity: 1, vatRate: 0.2 }));
    // Act
    const result = computeVatTotals(lines, "NORMAL");
    // Assert
    expect(result.ht).toBe("1.01");
    expect(result.tva).toEqual([{ rate: 20, amount: "0.20", base: "1.01" }]);
  });

  it("FRANCHISE inchange : meme jeu de lignes -> ht:16.67, ttc:16.67, tva:[]", () => {
    // Arrange / Act
    const result = computeVatTotals(cr01Lines, "FRANCHISE");
    // Assert
    expect(result.ht).toBe("16.67");
    expect(result.ttc).toBe("16.67");
    expect(result.tva).toEqual([]);
  });

  it("INTRACOM inchange : meme jeu de lignes -> ht:16.67, ttc:16.67, tva:[]", () => {
    // Arrange / Act
    const result = computeVatTotals(cr01Lines, "INTRACOM");
    // Assert
    expect(result.ht).toBe("16.67");
    expect(result.ttc).toBe("16.67");
    expect(result.tva).toEqual([]);
  });
});

// CR-01 avoir : la négation d'un snapshot figé est exacte (jamais de recalcul), zéro sans "-0.00".
describe("negateVatTotals — négation exacte du snapshot figé (avoir)", () => {
  it("négate ht, ttc et chaque tva[] (amount, base) ; taux, régime et mention recopiés", () => {
    const frozen = {
      ht: "16.67",
      tva: [
        { rate: 5.5, amount: "0.46", base: "8.33" },
        { rate: 20, amount: "1.67", base: "8.33" },
      ],
      ttc: "18.80",
      regime: "NORMAL" as const,
      legalMention: null,
    };
    expect(negateVatTotals(frozen)).toEqual({
      ht: "-16.67",
      tva: [
        { rate: 5.5, amount: "-0.46", base: "-8.33" },
        { rate: 20, amount: "-1.67", base: "-8.33" },
      ],
      ttc: "-18.80",
      regime: "NORMAL",
      legalMention: null,
    });
  });

  it("zéro reste \"0.00\" (jamais \"-0.00\") et la mention légale FRANCHISE est recopiée", () => {
    const frozen = {
      ht: "0.00",
      tva: [],
      ttc: "0.00",
      regime: "FRANCHISE" as const,
      legalMention: "Article 293B du CGI — TVA non applicable",
    };
    expect(negateVatTotals(frozen)).toEqual({ ...frozen, legalMention: frozen.legalMention });
    expect(negateVatTotals(frozen).ht).toBe("0.00");
  });

  it("snapshot Phase 2 sans base par taux : négation sans planter, base non inventée", () => {
    const legacy = {
      ht: "100.00",
      tva: [{ rate: 20, amount: "20.00" }],
      ttc: "120.00",
      regime: "NORMAL",
      legalMention: null,
    } as unknown as Parameters<typeof negateVatTotals>[0];
    const negated = negateVatTotals(legacy);
    expect(negated.ht).toBe("-100.00");
    expect(negated.ttc).toBe("-120.00");
    expect(negated.tva).toEqual([{ rate: 20, amount: "-20.00" }]);
  });

  it("négation == recalcul pour une facture post-correctif (CR-01 : 16.66 / 18.79)", () => {
    const lines = [
      { unitPrice: "33.33", quantity: "0.25", vatRate: 0.2 },
      { unitPrice: "33.33", quantity: "0.25", vatRate: 0.055 },
    ];
    const original = computeVatTotals(lines, "NORMAL");
    const recomputed = computeVatTotals(
      lines.map((l) => ({ ...l, quantity: `-${l.quantity}` })),
      "NORMAL",
    );
    expect(negateVatTotals(original)).toEqual(recomputed);
  });
});

describe("resolveLineVatRate — D-07/D-08", () => {
  it("NORMAL : le taux de ligne (snapshot devis) prime sur le défaut org", () => {
    expect(resolveLineVatRate("NORMAL", "0.1", "0.2")).toBe(0.1);
  });

  it("NORMAL : taux de ligne absent (undefined) -> défaut org", () => {
    expect(resolveLineVatRate("NORMAL", undefined, "0.2000")).toBe(0.2);
  });

  it("NORMAL : taux de ligne null -> défaut org (number accepté)", () => {
    expect(resolveLineVatRate("NORMAL", null, 0.055)).toBe(0.055);
  });

  it("FRANCHISE : taux forcé à 0 même si la ligne porte 0.2 (A4)", () => {
    expect(resolveLineVatRate("FRANCHISE", "0.2", "0.2")).toBe(0);
  });

  it("INTRACOM : taux forcé à 0 (autoliquidation, A4)", () => {
    expect(resolveLineVatRate("INTRACOM", "0.1", "0.2")).toBe(0);
  });
});
