import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { EM_DASH, formatEur, formatHoursFromMinutes, formatPct, memberProfileFormSchema } from "./model";

// Les formateurs et les messages de validation sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("entities/profitability/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("formate montant, heures et pourcentage en en-GB", () => {
    expect(formatEur("1234.5")).toBe("€1,234.50");
    expect(formatEur("-150.00")).toBe("-€150.00");
    expect(formatEur(null)).toBe(EM_DASH);
    expect(formatHoursFromMinutes(750)).toBe("12.5 h");
    expect(formatPct("32.5")).toBe("32.5%");
    expect(formatPct("200.0")).toBe("200.0%");
    expect(formatPct(null)).toBe(EM_DASH);
  });

  it("renvoie les messages du profil membre en anglais", () => {
    const capacity = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "81", costRate: "" });
    expect(capacity.success).toBe(false);
    if (!capacity.success) {
      expect(capacity.error.issues.map((issue) => issue.message)).toContain(
        "Capacity must be greater than 0 and no more than 80 h.",
      );
    }
    const cost = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "35", costRate: "-1" });
    expect(cost.success).toBe(false);
    if (!cost.success) {
      expect(cost.error.issues.map((issue) => issue.message)).toContain(
        "Hourly cost must be zero or a positive number.",
      );
    }
    const decimals = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "12.345", costRate: "45.555" });
    expect(decimals.success).toBe(false);
    if (!decimals.success) {
      const messages = decimals.error.issues.map((issue) => issue.message);
      expect(messages).toContain("Capacity accepts at most two decimal places.");
      expect(messages).toContain("Hourly cost accepts at most two decimal places.");
    }
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    const plain = (value: string): string => value.replace(/[\u202f\u00a0]/g, " ");
    expect(plain(formatEur("1234.5"))).toBe("1 234,50 €");
    expect(plain(formatPct("32.5"))).toBe("32,5 %");
    const result = memberProfileFormSchema.safeParse({ weeklyCapacityHours: "0", costRate: "" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        "La capacité doit être supérieure à 0 et ne pas dépasser 80 h.",
      );
    }
  });
});
