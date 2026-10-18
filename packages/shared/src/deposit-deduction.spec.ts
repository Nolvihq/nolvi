import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import {
  allocateCentsLargestRemainder,
  buildDepositDeductionLines,
  type BudgetVatLineInput,
  type DepositDeductionLine,
  type DepositPaymentInput,
} from "./deposit-deduction";

// D-11 : déduction d'acomptes/soldes v1.1 sur la facture de budget. Fonction pure, sans Docker.
// Convention Factur-X (BR-27) : quantité -1, prix unitaire toujours positif.

const MONO_BUDGET: BudgetVatLineInput[] = [{ quantity: "1", unitPrice: "1800.00", vatRate: 0.2 }];
const MULTI_BUDGET: BudgetVatLineInput[] = [
  { quantity: "1", unitPrice: "600.00", vatRate: 0.2 },
  { quantity: "1", unitPrice: "400.00", vatRate: 0.1 },
];

const deposit = (amountCents: number, paidOn = "2026-09-15"): DepositPaymentInput => ({
  kind: "DEPOSIT",
  amountCents,
  paidOn,
});

function expectBr27(lines: DepositDeductionLine[]): void {
  for (const l of lines) {
    expect(l.quantity).toBe("-1");
    expect(new Decimal(l.unitPrice).gt(0)).toBe(true);
  }
}

describe("buildDepositDeductionLines — D-11", () => {
  it("mono-taux 20 % : 432.00 TTC -> 360.00 HT, libellé daté", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MONO_BUDGET,
      payments: [deposit(43200)],
      paymentsAreTtc: true,
    });
    expect(lines).toEqual([
      { description: "Acompte déjà versé (15/09/2026)", quantity: "-1", unitPrice: "360.00", vatRate: 0.2 },
    ]);
    expectBr27(lines);
  });

  it("BALANCE -> libellé « Solde déjà versé »", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MONO_BUDGET,
      payments: [{ kind: "BALANCE", amountCents: 43200, paidOn: "2026-10-01" }],
      paymentsAreTtc: true,
    });
    expect(lines[0].description).toBe("Solde déjà versé (01/10/2026)");
  });

  it("une ligne par paiement : acompte puis solde, dans l'ordre d'entrée", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MONO_BUDGET,
      payments: [deposit(43200), { kind: "BALANCE", amountCents: 72000, paidOn: "2026-10-01" }],
      paymentsAreTtc: true,
    });
    expect(lines.map((l) => l.unitPrice)).toEqual(["360.00", "600.00"]);
    expect(lines[0].description.startsWith("Acompte")).toBe(true);
    expect(lines[1].description.startsWith("Solde")).toBe(true);
    expectBr27(lines);
  });

  it("multi-taux : une ligne par groupe de taux, prorata des TTC de groupe (720 / 440)", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MULTI_BUDGET,
      payments: [deposit(30000)],
      paymentsAreTtc: true,
    });
    // 300.00 TTC -> 186.21 (20 %) + 113.79 (10 %) ; HT = 155.18 et 103.45 (ROUND_HALF_UP)
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.vatRate, l.unitPrice])).toEqual([
      [0.1, "103.45"],
      [0.2, "155.18"],
    ]);
    expectBr27(lines);
  });

  it("propriété : Σ parts TTC == paiement exactement (plus fort reste)", () => {
    for (const total of [1, 7, 30000, 99999, 123457]) {
      const parts = allocateCentsLargestRemainder(total, [new Decimal(720), new Decimal(440), new Decimal(33.33)]);
      expect(parts.reduce((acc, p) => acc.plus(p), new Decimal(0)).toNumber()).toBe(total);
      expect(parts.every((p) => p.isInteger() && p.gte(0))).toBe(true);
    }
  });

  it("paymentsAreTtc=false (snapshot sans ttcTotal) : HT = paiement, sans division par (1+r)", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MONO_BUDGET,
      payments: [deposit(50000)],
      paymentsAreTtc: false,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].unitPrice).toBe("500.00");
    expect(lines[0].vatRate).toBe(0.2);
  });

  it("plafond : paiement > budget -> HT déduit <= HT du groupe, jamais de groupe négatif", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: [{ quantity: "1", unitPrice: "100.00", vatRate: 0.2 }],
      payments: [deposit(20000), deposit(12000)],
      paymentsAreTtc: true,
    });
    // 200.00 TTC -> 166.67 HT plafonné à 100.00 ; le second paiement n'a plus rien à déduire
    expect(lines).toHaveLength(1);
    expect(lines[0].unitPrice).toBe("100.00");
    expectBr27(lines);
  });

  it("plafond cumulé sur plusieurs paiements : la somme déduite ne dépasse jamais le HT", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: MONO_BUDGET,
      payments: [deposit(150000), deposit(150000)],
      paymentsAreTtc: true,
    });
    const total = lines.reduce((acc, l) => acc.plus(l.unitPrice), new Decimal(0));
    expect(total.lte(1800)).toBe(true);
    expect(lines.map((l) => l.unitPrice)).toEqual(["1250.00", "550.00"]);
  });

  it("FRANCHISE / INTRACOM (taux résolus à 0) : HT déduit = montant du paiement, vatRate 0", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: [{ quantity: "1", unitPrice: "1800.00", vatRate: 0 }],
      payments: [deposit(36000)],
      paymentsAreTtc: true,
    });
    expect(lines).toEqual([
      { description: "Acompte déjà versé (15/09/2026)", quantity: "-1", unitPrice: "360.00", vatRate: 0 },
    ]);
  });

  it("aucun paiement -> []", () => {
    expect(buildDepositDeductionLines({ budgetLines: MONO_BUDGET, payments: [], paymentsAreTtc: true })).toEqual([]);
  });

  it("aucune ligne budget -> []", () => {
    expect(
      buildDepositDeductionLines({ budgetLines: [], payments: [deposit(43200)], paymentsAreTtc: true }),
    ).toEqual([]);
  });

  it("paiement nul -> aucune ligne", () => {
    expect(
      buildDepositDeductionLines({ budgetLines: MONO_BUDGET, payments: [deposit(0)], paymentsAreTtc: true }),
    ).toEqual([]);
  });

  it("une part nulle (0.00) d'un groupe ne produit pas de ligne", () => {
    const lines = buildDepositDeductionLines({
      budgetLines: [
        { quantity: "1", unitPrice: "10000.00", vatRate: 0.2 },
        { quantity: "1", unitPrice: "0.01", vatRate: 0.1 },
      ],
      payments: [deposit(100)],
      paymentsAreTtc: true,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0].vatRate).toBe(0.2);
    expectBr27(lines);
  });

  it("date d'encaissement malformée -> erreur explicite", () => {
    expect(() =>
      buildDepositDeductionLines({
        budgetLines: MONO_BUDGET,
        payments: [deposit(43200, "15/09/2026")],
        paymentsAreTtc: true,
      }),
    ).toThrow(/paidOn/);
  });
});
