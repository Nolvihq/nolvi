import { describe, it, expect } from "vitest";
import { computeMargins, occupancyRates } from "./margins";

describe("computeMargins", () => {
  it("calcule marges prévue et réalisée avec leurs pourcentages", () => {
    expect(
      computeMargins({ budgeted: "10000.00", invoiced: "6000.00", cost: "2500.00", minutes: 120, uncostedMinutes: 0 }),
    ).toEqual({
      cost: "2500.00",
      marginPlanned: "7500.00",
      marginPlannedPct: "75.0",
      marginRealized: "3500.00",
      marginRealizedPct: "58.3",
    });
  });

  it("ne calcule aucune marge quand du temps n'a pas de coût interne (D-06)", () => {
    expect(
      computeMargins({ budgeted: "10000.00", invoiced: "6000.00", cost: "2500.00", minutes: 120, uncostedMinutes: 30 }),
    ).toEqual({
      cost: null,
      marginPlanned: null,
      marginPlannedPct: null,
      marginRealized: null,
      marginRealizedPct: null,
    });
  });

  it("laisse la marge prévue à null sans budget, la réalisée reste calculée", () => {
    const result = computeMargins({ budgeted: null, invoiced: "6000.00", cost: "2500.00", minutes: 120, uncostedMinutes: 0 });
    expect(result.marginPlanned).toBeNull();
    expect(result.marginPlannedPct).toBeNull();
    expect(result.marginRealized).toBe("3500.00");
  });

  it("n'affiche jamais 0 % quand rien n'est facturé : pourcentage null, marge négative", () => {
    const result = computeMargins({ budgeted: "10000.00", invoiced: "0.00", cost: "2500.00", minutes: 120, uncostedMinutes: 0 });
    expect(result.marginRealized).toBe("-2500.00");
    expect(result.marginRealizedPct).toBeNull();
  });

  it("pourcentage null quand le budget est nul", () => {
    const result = computeMargins({ budgeted: "0.00", invoiced: "100.00", cost: "10.00", minutes: 120, uncostedMinutes: 0 });
    expect(result.marginPlanned).toBe("-10.00");
    expect(result.marginPlannedPct).toBeNull();
  });

  it("sans aucune saisie de temps, coût et marges sont null : jamais une marge de 100 % fictive (D-06)", () => {
    expect(
      computeMargins({ budgeted: "10000.00", invoiced: "4000.00", cost: "0.00", minutes: 0, uncostedMinutes: 0 }),
    ).toEqual({
      cost: null,
      marginPlanned: null,
      marginPlannedPct: null,
      marginRealized: null,
      marginRealizedPct: null,
    });
  });

  it("garde la précision décimale exacte (pas de dérive flottante)", () => {
    const result = computeMargins({ budgeted: "0.30", invoiced: "0.30", cost: "0.10", minutes: 120, uncostedMinutes: 0 });
    expect(result.marginPlanned).toBe("0.20");
    expect(result.marginRealizedPct).toBe("66.7");
  });
});

describe("occupancyRates", () => {
  it("calcule capacité et taux sur la fenêtre", () => {
    expect(
      occupancyRates({ weeklyCapacityHours: "35", windowDays: 90, billableMinutes: 13500, totalMinutes: 27000 }),
    ).toEqual({ capacityHours: "450.00", billableRatePct: "50.0", totalRatePct: "100.0" });
  });

  it("ne plafonne pas le taux à 100 %", () => {
    const result = occupancyRates({
      weeklyCapacityHours: "35",
      windowDays: 90,
      billableMinutes: 0,
      totalMinutes: 54000,
    });
    expect(result.totalRatePct).toBe("200.0");
  });

  it("renvoie null partout quand la capacité est nulle", () => {
    expect(
      occupancyRates({ weeklyCapacityHours: "0", windowDays: 90, billableMinutes: 600, totalMinutes: 600 }),
    ).toEqual({ capacityHours: null, billableRatePct: null, totalRatePct: null });
  });

  it("utilise la capacité non arrondie pour le ratio", () => {
    // 37.5 h x 10 j / 7 = 53.5714... h (sortie arrondie 53.57)
    const result = occupancyRates({
      weeklyCapacityHours: "37.5",
      windowDays: 10,
      billableMinutes: 0,
      totalMinutes: 3000, // 50 h
    });
    expect(result.capacityHours).toBe("53.57");
    expect(result.totalRatePct).toBe("93.3");
  });
});
