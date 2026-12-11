import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import {
  buildDepositRepriseLines,
  formatEurosFr,
  formatVatRatePercent,
  legacyDepositHtByRate,
  remainingByRate,
  repriseLabelForInvoice,
  repriseLabelForPayment,
  type RateAmount,
  type RepriseDeposit,
} from "./deposit-reprise";

// D-07 / D-09 / D-18 : reprise d'un acompte sur la facture de solde, par acompte et par taux.
// Fonctions pures, sans base de données. Le HT repris n'est jamais divisé : il se consomme en entier.

const amount = (vatRate: number, ht: string): RateAmount => ({ vatRate, ht });
const deposit = (ref: string, perRate: RateAmount[]): RepriseDeposit<string> => ({
  ref,
  perRate,
  label: (vatRate, ht) => `${ref}|${vatRate}|${ht}`,
});
const sum = (values: string[]): Decimal => values.reduce((acc, v) => acc.plus(v), new Decimal(0));

describe("buildDepositRepriseLines — D-07, D-09", () => {
  it("acompte 800 HT à 20 %, base 1000 : une ligne -1 x 800.00, base restante 200", () => {
    const lines = buildDepositRepriseLines({
      bases: [amount(0.2, "1000.00")],
      deposits: [deposit("A", [amount(0.2, "800.00")])],
    });
    expect(lines).toEqual([{ ref: "A", description: "A|0.2|800.00", quantity: "-1", unitPrice: "800.00", vatRate: 0.2 }]);
    expect(remainingByRate([amount(0.2, "1000.00")], [amount(0.2, "800.00")])).toEqual([amount(0.2, "200.00")]);
  });

  it("acompte 1000 HT, base 300 : reprend 300.00 ; facture suivante (base 900) reprend 700.00 ; somme 1000.00", () => {
    const total = [amount(0.2, "1000.00")];
    const first = buildDepositRepriseLines({ bases: [amount(0.2, "300.00")], deposits: [deposit("A", total)] });
    expect(first.map((l) => l.unitPrice)).toEqual(["300.00"]);

    const rest = remainingByRate(total, [amount(0.2, first[0].unitPrice)]);
    expect(rest).toEqual([amount(0.2, "700.00")]);

    const second = buildDepositRepriseLines({ bases: [amount(0.2, "900.00")], deposits: [deposit("A", rest)] });
    expect(second.map((l) => l.unitPrice)).toEqual(["700.00"]);
    expect(sum([first[0].unitPrice, second[0].unitPrice]).toFixed(2)).toBe("1000.00");
  });

  it("reprise égale à la base : base restante 0, aucune ligne pour l'acompte suivant au même taux", () => {
    const lines = buildDepositRepriseLines({
      bases: [amount(0.2, "500.00")],
      deposits: [deposit("A", [amount(0.2, "500.00")]), deposit("B", [amount(0.2, "100.00")])],
    });
    expect(lines.map((l) => [l.ref, l.unitPrice])).toEqual([["A", "500.00"]]);
  });

  it("un centime de plus que la base : plafonnée à la base, le reste demeure disponible", () => {
    const total = [amount(0.2, "500.01")];
    const lines = buildDepositRepriseLines({ bases: [amount(0.2, "500.00")], deposits: [deposit("A", total)] });
    expect(lines.map((l) => l.unitPrice)).toEqual(["500.00"]);
    expect(remainingByRate(total, [amount(0.2, "500.00")])).toEqual([amount(0.2, "0.01")]);
  });

  it("acompte à deux taux, facture à un seul taux : seule la part de ce taux est reprise", () => {
    const dep = deposit("A", [amount(0.055, "300.00"), amount(0.2, "600.00")]);
    const lines = buildDepositRepriseLines({ bases: [amount(0.2, "1000.00")], deposits: [dep] });
    expect(lines.map((l) => [l.vatRate, l.unitPrice])).toEqual([[0.2, "600.00"]]);
    expect(remainingByRate(dep.perRate, [amount(0.2, "600.00")])).toEqual([amount(0.055, "300.00")]);
  });

  it("acompte 20 %, facture 5,5 % : aucune ligne (base sans taux commun)", () => {
    const lines = buildDepositRepriseLines({
      bases: [amount(0.055, "1000.00")],
      deposits: [deposit("A", [amount(0.2, "800.00")])],
    });
    expect(lines).toEqual([]);
  });

  it("deux acomptes 20 %, base 1000, 600 + 600 : 600.00 puis 400.00", () => {
    const lines = buildDepositRepriseLines({
      bases: [amount(0.2, "1000.00")],
      deposits: [deposit("A", [amount(0.2, "600.00")]), deposit("B", [amount(0.2, "600.00")])],
    });
    expect(lines.map((l) => [l.ref, l.unitPrice])).toEqual([
      ["A", "600.00"],
      ["B", "400.00"],
    ]);
  });

  it("deux acomptes au même taux donnent deux lignes ; un même couple acompte et taux n'en donne qu'une", () => {
    const two = buildDepositRepriseLines({
      bases: [amount(0.2, "1000.00")],
      deposits: [deposit("A", [amount(0.2, "100.00")]), deposit("B", [amount(0.2, "100.00")])],
    });
    expect(two).toHaveLength(2);

    const one = buildDepositRepriseLines({
      bases: [amount(0.2, "1000.00")],
      deposits: [deposit("A", [amount(0.2, "100.00"), amount(0.2, "50.00")])],
    });
    expect(one.map((l) => l.unitPrice)).toEqual(["150.00"]);
  });

  it("aucun acompte, aucune base : liste vide, sans erreur", () => {
    expect(buildDepositRepriseLines({ bases: [amount(0.2, "100.00")], deposits: [] })).toEqual([]);
    expect(buildDepositRepriseLines({ bases: [], deposits: [deposit("A", [amount(0.2, "100.00")])] })).toEqual([]);
    expect(buildDepositRepriseLines({ bases: [], deposits: [] })).toEqual([]);
  });

  it("montants nuls ou négatifs ignorés", () => {
    const lines = buildDepositRepriseLines({
      bases: [amount(0.2, "100.00")],
      deposits: [deposit("A", [amount(0.2, "0.00")]), deposit("B", [amount(0.2, "-5.00")])],
    });
    expect(lines).toEqual([]);
  });

  it("ordre : acomptes dans l'ordre reçu, taux croissants, résultat identique à chaque appel", () => {
    const input = {
      bases: [amount(0.2, "1000.00"), amount(0.055, "1000.00")],
      deposits: [
        deposit("B", [amount(0.2, "10.00"), amount(0.055, "20.00")]),
        deposit("A", [amount(0.055, "30.00"), amount(0.2, "40.00")]),
      ],
    };
    const lines = buildDepositRepriseLines(input);
    expect(lines.map((l) => [l.ref, l.vatRate])).toEqual([
      ["B", 0.055],
      ["B", 0.2],
      ["A", 0.055],
      ["A", 0.2],
    ]);
    expect(buildDepositRepriseLines(input)).toEqual(lines);
  });

  it("propriété : Σ repris par couple <= HT de l'acompte, Σ repris par taux <= base (tirages déterministes)", () => {
    let seed = 12345;
    const next = (max: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor(seed / 65536) % max;
    };
    const rates = [0.2, 0.1, 0.055];
    const cents = (n: number): string => new Decimal(n).div(100).toFixed(2);

    for (let run = 0; run < 300; run++) {
      const bases = rates.map((r) => amount(r, cents(next(20000))));
      const deposits = Array.from({ length: 1 + next(4) }, (_, i) =>
        deposit(
          `D${i}`,
          rates.filter(() => next(2) === 1).map((r) => amount(r, cents(next(15000)))),
        ),
      );
      const lines = buildDepositRepriseLines({ bases, deposits });

      for (const d of deposits) {
        for (const r of rates) {
          const own = lines.filter((l) => l.ref === d.ref && l.vatRate === r);
          const available = sum(d.perRate.filter((p) => p.vatRate === r).map((p) => p.ht));
          expect(sum(own.map((l) => l.unitPrice)).lte(available)).toBe(true);
          expect(own.length).toBeLessThanOrEqual(1);
        }
      }
      for (const b of bases) {
        const taken = sum(lines.filter((l) => l.vatRate === b.vatRate).map((l) => l.unitPrice));
        expect(taken.lte(b.ht)).toBe(true);
      }
      expect(lines.every((l) => new Decimal(l.unitPrice).gt(0) && l.quantity === "-1")).toBe(true);
    }
  });
});

describe("remainingByRate", () => {
  it("ne renvoie jamais de négatif et omet les taux à 0", () => {
    const rest = remainingByRate(
      [amount(0.2, "100.00"), amount(0.1, "50.00"), amount(0.055, "10.00")],
      [amount(0.2, "100.00"), amount(0.1, "80.00"), amount(0.021, "5.00")],
    );
    expect(rest).toEqual([amount(0.055, "10.00")]);
  });

  it("additionne les montants d'un même taux, côté total comme côté consommé", () => {
    const rest = remainingByRate(
      [amount(0.2, "60.00"), amount(0.2, "40.00")],
      [amount(0.2, "10.00"), amount(0.2, "15.50")],
    );
    expect(rest).toEqual([amount(0.2, "74.50")]);
  });

  it("taux croissants, sans rien consommé : renvoie le total", () => {
    expect(remainingByRate([amount(0.2, "10.00"), amount(0.1, "5.00")], [])).toEqual([
      amount(0.1, "5.00"),
      amount(0.2, "10.00"),
    ]);
  });
});

describe("legacyDepositHtByRate — C-04", () => {
  const budget = [{ quantity: "1", unitPrice: "1000.00", vatRate: 0.2 }];

  it("snapshot TTC : 30000 centimes sur 1000 HT à 20 % donnent 250.00", () => {
    expect(legacyDepositHtByRate({ amountCents: 30000, budgetLines: budget, paymentsAreTtc: true, fallbackRate: 0.2 })).toEqual([
      amount(0.2, "250.00"),
    ]);
  });

  it("snapshot sans ttcTotal : le montant est une base HT, sans division", () => {
    expect(legacyDepositHtByRate({ amountCents: 30000, budgetLines: budget, paymentsAreTtc: false, fallbackRate: 0.2 })).toEqual([
      amount(0.2, "300.00"),
    ]);
  });

  it("deux taux : réparti au prorata du TTC, taux croissants", () => {
    const rows = legacyDepositHtByRate({
      amountCents: 114000,
      budgetLines: [
        { quantity: "1", unitPrice: "400.00", vatRate: 0.2 },
        { quantity: "1", unitPrice: "600.00", vatRate: 0.1 },
      ],
      paymentsAreTtc: true,
      fallbackRate: 0.2,
    });
    // TTC budget : 400 x 1,2 = 480 et 600 x 1,1 = 660 ; un encaissé égal au TTC budget redonne les HT du budget.
    expect(rows).toEqual([amount(0.1, "600.00"), amount(0.2, "400.00")]);
  });

  it("deux appels identiques donnent le même résultat", () => {
    const call = () => legacyDepositHtByRate({ amountCents: 33333, budgetLines: budget, paymentsAreTtc: true, fallbackRate: 0.2 });
    expect(call()).toEqual(call());
  });

  it("sans ligne : un groupe au taux de repli", () => {
    expect(legacyDepositHtByRate({ amountCents: 12000, budgetLines: [], paymentsAreTtc: true, fallbackRate: 0.2 })).toEqual([
      amount(0.2, "100.00"),
    ]);
  });

  it("montant nul ou négatif : aucune ligne", () => {
    expect(legacyDepositHtByRate({ amountCents: 0, budgetLines: budget, paymentsAreTtc: true, fallbackRate: 0.2 })).toEqual([]);
    expect(legacyDepositHtByRate({ amountCents: -5, budgetLines: budget, paymentsAreTtc: true, fallbackRate: 0.2 })).toEqual([]);
  });
});

describe("libellés de reprise — D-07, D-18", () => {
  it("acompte numéroté : numéro, date, taux", () => {
    expect(repriseLabelForInvoice("FA-2026-0007", "2026-03-15", 0.2)).toBe("Reprise acompte FA-2026-0007 du 15/03/2026 (TVA 20 %)");
  });

  it("acompte v1.1 : date d'encaissement, TTC, part HT, sans numéro", () => {
    expect(repriseLabelForPayment("2026-03-15", 120000, 0.055, "1137.44")).toBe(
      "Reprise acompte versé le 15/03/2026 (1 200,00 € TTC ; part HT reprise à 5,5 % : 1 137,44 €)",
    );
  });

  it("en : mots anglais, montants et taux en-GB, date jour/mois/année", () => {
    expect(repriseLabelForInvoice("FA-2026-0007", "2026-03-15", 0.055, "en")).toBe(
      "Deposit deduction FA-2026-0007 of 15/03/2026 (VAT 5.5%)",
    );
    expect(repriseLabelForPayment("2026-03-15", 120000, 0.055, "1137.44", "en")).toBe(
      "Deposit deduction for payment received on 15/03/2026 (€1,200.00 incl. VAT; excl. VAT portion deducted at 5.5%: €1,137.44)",
    );
  });

  it("fr explicite : identique à l'absence de langue", () => {
    expect(repriseLabelForInvoice("FA-1", "2026-03-15", 0.2, "fr")).toBe(repriseLabelForInvoice("FA-1", "2026-03-15", 0.2));
    expect(repriseLabelForPayment("2026-03-15", 120000, 0.2, "1000.00", "fr")).toBe(
      repriseLabelForPayment("2026-03-15", 120000, 0.2, "1000.00"),
    );
  });

  it("en : date invalide, erreur explicite", () => {
    expect(() => repriseLabelForInvoice("FA-1", "15/03/2026", 0.2, "en")).toThrow(/YYYY-MM-DD/);
  });

  it("date invalide : erreur explicite", () => {
    expect(() => repriseLabelForInvoice("FA-1", "15/03/2026", 0.2)).toThrow(/YYYY-MM-DD/);
    expect(() => repriseLabelForPayment("2026-3-5", 100, 0.2, "1.00")).toThrow(/YYYY-MM-DD/);
  });
});

describe("formatVatRatePercent", () => {
  it.each([
    [0.2, "20"],
    [0.1, "10"],
    [0.055, "5,5"],
    [0.021, "2,1"],
    [0, "0"],
  ])("%s -> %s", (rate, expected) => {
    expect(formatVatRatePercent(rate)).toBe(expected);
  });
});

describe("formatEurosFr", () => {
  it.each([
    ["1200.00", "1 200,00 €"],
    ["0.00", "0,00 €"],
    ["999.99", "999,99 €"],
    ["1000.00", "1 000,00 €"],
    ["1234567.89", "1 234 567,89 €"],
    ["-1200.00", "-1 200,00 €"],
    ["12.5", "12,50 €"],
  ])("%s -> %s", (input, expected) => {
    expect(formatEurosFr(input)).toBe(expected);
  });

  it("utilise une espace simple, jamais d'espace insécable", () => {
    expect(formatEurosFr("1200.00")).not.toMatch(/[\u00a0\u202f]/);
  });
});
