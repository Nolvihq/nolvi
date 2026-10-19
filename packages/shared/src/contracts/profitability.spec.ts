import { describe, it, expect } from "vitest";
import {
  DEFAULT_WEEKLY_CAPACITY_HOURS,
  DEFAULT_WINDOW_DAYS,
  MAX_WEEKLY_CAPACITY_HOURS,
  MAX_WINDOW_MONTHS,
  ORG_TIMEZONE,
  PeriodShortcut,
  parisToday,
  parisYear,
  resolvePeriodShortcut,
  validateWindow,
} from "./profitability";

// Midi UTC d'une date YYYY-MM-DD : toujours le même jour à Paris (UTC+1/+2).
const noonUtc = (ymd: string): Date => new Date(`${ymd}T12:00:00Z`);

describe("constantes rentabilité", () => {
  it("expose les valeurs de décision D-12 / D-17", () => {
    expect(ORG_TIMEZONE).toBe("Europe/Paris");
    expect(DEFAULT_WEEKLY_CAPACITY_HOURS).toBe(35);
    expect(MAX_WEEKLY_CAPACITY_HOURS).toBe(80);
    expect(MAX_WINDOW_MONTHS).toBe(12);
    expect(DEFAULT_WINDOW_DAYS).toBe(90);
  });
});

describe("parisToday", () => {
  it("bascule au lendemain en heure d'été (CEST, UTC+2)", () => {
    expect(parisToday(new Date("2026-03-31T22:30:00Z"))).toBe("2026-04-01");
  });

  it("bascule au lendemain en heure d'hiver (CET, UTC+1)", () => {
    expect(parisToday(new Date("2026-01-31T23:30:00Z"))).toBe("2026-02-01");
  });

  it("reste sur le même jour avant minuit Paris", () => {
    expect(parisToday(new Date("2026-01-31T22:30:00Z"))).toBe("2026-01-31");
  });
});

describe("parisYear (PROD-07)", () => {
  it("passe à l'année suivante dès 00h00 Paris le 1er janvier (CET)", () => {
    expect(parisYear(new Date("2026-12-31T23:30:00Z"))).toBe(2027);
  });

  it("reste sur l'année en cours à 23h59 Paris le 31 décembre", () => {
    expect(parisYear(new Date("2026-12-31T22:59:00Z"))).toBe(2026);
  });

  it("reste sur l'année en heure d'été (CEST, UTC+2)", () => {
    expect(parisYear(new Date("2026-06-30T22:30:00Z"))).toBe(2026);
  });
});

describe("resolvePeriodShortcut", () => {
  it("last90 = 90 jours inclusifs finissant aujourd'hui", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.LAST_90, noonUtc("2026-10-17"))).toEqual({
      from: "2026-07-20",
      to: "2026-10-17",
    });
  });

  it("prevMonth = mois civil précédent", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.PREV_MONTH, noonUtc("2026-03-10"))).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
  });

  it("prevMonth franchit la limite d'année", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.PREV_MONTH, noonUtc("2026-01-05"))).toEqual({
      from: "2025-12-01",
      to: "2025-12-31",
    });
  });

  it("prevMonth gère l'année bissextile", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.PREV_MONTH, noonUtc("2028-03-02"))).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });

  it("prevQuarter = trimestre civil précédent", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.PREV_QUARTER, noonUtc("2026-05-15"))).toEqual({
      from: "2026-01-01",
      to: "2026-03-31",
    });
  });

  it("prevQuarter franchit la limite d'année", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.PREV_QUARTER, noonUtc("2026-02-01"))).toEqual({
      from: "2025-10-01",
      to: "2025-12-31",
    });
  });

  it("ytd = 1er janvier -> aujourd'hui", () => {
    expect(resolvePeriodShortcut(PeriodShortcut.YTD, noonUtc("2026-10-17"))).toEqual({
      from: "2026-01-01",
      to: "2026-10-17",
    });
  });

  it("utilise la date Paris, pas la date UTC", () => {
    // 22:30Z le 31 mars = 1er avril à Paris -> prevMonth = mars.
    expect(
      resolvePeriodShortcut(PeriodShortcut.PREV_MONTH, new Date("2026-03-31T22:30:00Z")),
    ).toEqual({ from: "2026-03-01", to: "2026-03-31" });
  });
});

describe("validateWindow", () => {
  it("accepte l'absence totale de dates (défaut appliqué plus tard)", () => {
    expect(validateWindow(undefined, undefined)).toEqual({ ok: true });
  });

  it("rejette une fenêtre à moitié renseignée", () => {
    expect(validateWindow("2026-01-01", undefined)).toEqual({ ok: false, reason: "partial" });
    expect(validateWindow(undefined, "2026-01-01")).toEqual({ ok: false, reason: "partial" });
  });

  it("rejette une date inexistante ou mal formée", () => {
    expect(validateWindow("2026-02-30", "2026-03-01")).toEqual({ ok: false, reason: "invalid" });
    expect(validateWindow("2026-1-01", "2026-03-01")).toEqual({ ok: false, reason: "invalid" });
    expect(validateWindow("2026-01-01", "pas-une-date")).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejette une fenêtre inversée", () => {
    expect(validateWindow("2026-03-02", "2026-03-01")).toEqual({ ok: false, reason: "inverted" });
  });

  it("accepte exactement 12 mois", () => {
    expect(validateWindow("2026-01-01", "2026-12-31")).toEqual({ ok: true });
  });

  it("rejette au-delà de 12 mois", () => {
    expect(validateWindow("2026-01-01", "2027-01-01")).toEqual({ ok: false, reason: "tooLong" });
  });

  it("borne 12 mois avec fin de mois (31 janvier)", () => {
    expect(validateWindow("2026-01-31", "2027-01-30")).toEqual({ ok: true });
    expect(validateWindow("2026-01-31", "2027-01-31")).toEqual({ ok: false, reason: "tooLong" });
  });

  it("borne 12 mois depuis un 29 février (clamp fin de mois)", () => {
    expect(validateWindow("2024-02-29", "2025-02-27")).toEqual({ ok: true });
    expect(validateWindow("2024-02-29", "2025-02-28")).toEqual({ ok: false, reason: "tooLong" });
  });

  it("accepte une fenêtre d'un seul jour", () => {
    expect(validateWindow("2026-05-05", "2026-05-05")).toEqual({ ok: true });
  });
});
