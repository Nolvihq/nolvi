import { describe, expect, it } from "vitest";
import { ApiError } from "@/shared/api/client";
import {
  EM_DASH,
  formatDateFr,
  formatEur,
  formatHoursFromMinutes,
  formatPct,
  isRetryable,
  memberProfileFormSchema,
} from "./model";

// Spec unitaire des helpers purs de l'entité rentabilité (04-UI-SPEC §Interaction & State Contract).
// Intl fr-FR sépare les milliers par U+202F et la devise par U+00A0 : on normalise en espace simple.
const plain = (value: string): string => value.replace(/[\u202F\u00A0]/g, " ");

const CAPACITY_MESSAGE = "La capacité doit être supérieure à 0 et ne pas dépasser 80 h.";
const COST_MESSAGE = "Le coût horaire doit être un nombre positif ou nul.";
const CAPACITY_DECIMALS_MESSAGE = "La capacité accepte deux décimales au maximum.";
const COST_DECIMALS_MESSAGE = "Le coût horaire accepte deux décimales au maximum.";

describe("formatEur", () => {
  it("formate un montant positif en EUR fr-FR", () => {
    expect(plain(formatEur("1234.5"))).toBe("1 234,50 €");
  });

  it("garde le signe moins d'un montant négatif", () => {
    expect(plain(formatEur("-150.00"))).toBe("-150,00 €");
  });

  it("renvoie un tiret cadratin pour null", () => {
    expect(formatEur(null)).toBe(EM_DASH);
    expect(EM_DASH).toBe("—");
  });
});

describe("formatHoursFromMinutes", () => {
  it("convertit les minutes en heures avec 1 décimale max", () => {
    expect(plain(formatHoursFromMinutes(750))).toBe("12,5 h");
  });

  it("affiche 0 h sans décimale", () => {
    expect(plain(formatHoursFromMinutes(0))).toBe("0 h");
  });
});

describe("formatPct", () => {
  it("formate avec 1 décimale et une virgule", () => {
    expect(plain(formatPct("32.5"))).toBe("32,5 %");
  });

  it("garde 1 décimale fixe, sans plafonner à 100 %", () => {
    expect(plain(formatPct("200.0"))).toBe("200,0 %");
  });

  it("renvoie un tiret cadratin pour null", () => {
    expect(formatPct(null)).toBe(EM_DASH);
  });
});

describe("formatDateFr", () => {
  it("convertit YYYY-MM-DD en JJ/MM/AAAA", () => {
    expect(formatDateFr("2026-03-05")).toBe("05/03/2026");
  });
});

describe("memberProfileFormSchema", () => {
  it("accepte la virgule décimale et un coût vide (null)", () => {
    const parsed = memberProfileFormSchema.parse({ weeklyCapacityHours: "3,5", costRate: "" });
    expect(parsed).toEqual({ weeklyCapacityHours: 3.5, costRate: null });
  });

  it("accepte un coût avec virgule", () => {
    const parsed = memberProfileFormSchema.parse({ weeklyCapacityHours: "35", costRate: "45,50" });
    expect(parsed).toEqual({ weeklyCapacityHours: 35, costRate: 45.5 });
  });

  it("accepte un coût égal à 0 et la capacité maximale 80", () => {
    const parsed = memberProfileFormSchema.parse({ weeklyCapacityHours: "80", costRate: "0" });
    expect(parsed).toEqual({ weeklyCapacityHours: 80, costRate: 0 });
  });

  it.each(["0", "81", "abc", ""])("rejette la capacité %j avec le message FR", (capacity) => {
    const result = memberProfileFormSchema.safeParse({ weeklyCapacityHours: capacity, costRate: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(CAPACITY_MESSAGE);
    }
  });

  it.each(["-1", "abc"])("rejette le coût %j avec le message FR", (cost) => {
    const result = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "35", costRate: cost });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(COST_MESSAGE);
    }
  });
});

describe("memberProfileFormSchema : 2 décimales maximum (miroir de l'API)", () => {
  it("accepte 2 décimales sur le coût et la capacité", () => {
    const parsed = memberProfileFormSchema.parse({ weeklyCapacityHours: "37,25", costRate: "45,55" });
    expect(parsed).toEqual({ weeklyCapacityHours: 37.25, costRate: 45.55 });
  });

  it.each(["45,555", "45.555", "0,001"])("rejette le coût %j avec un message de champ", (cost) => {
    const result = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "35", costRate: cost });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(COST_DECIMALS_MESSAGE);
      expect(result.error.issues.every((issue) => issue.path[0] === "costRate")).toBe(true);
    }
  });

  it.each(["35,555", "12.345"])("rejette la capacité %j avec un message de champ", (capacity) => {
    const result = memberProfileFormSchema.safeParse({ weeklyCapacityHours: capacity, costRate: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(CAPACITY_DECIMALS_MESSAGE);
      expect(result.error.issues.every((issue) => issue.path[0] === "weeklyCapacityHours")).toBe(true);
    }
  });
});

describe("isRetryable", () => {
  it("ne réessaie jamais sur 403 ni 400", () => {
    expect(isRetryable(0, new ApiError(403))).toBe(false);
    expect(isRetryable(0, new ApiError(400))).toBe(false);
  });

  it("réessaie une seule fois sur les autres erreurs", () => {
    expect(isRetryable(0, new ApiError(500))).toBe(true);
    expect(isRetryable(0, new Error("réseau"))).toBe(true);
    expect(isRetryable(1, new ApiError(500))).toBe(false);
  });
});
