import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { HOURLY_RATE_INVALID_MESSAGE, hourlyRateSuccessMessage, parseHourlyRate } from "./model";
import { PROJECT_STATUS_META } from "./status";

// Les libellés de statut et les messages de taux sont lus à l'appel : la langue active à ce moment-là fait foi.

describe("entities/project en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche les trois statuts de projet en anglais, badges inchangés", () => {
    expect(PROJECT_STATUS_META.ACTIVE.label).toBe("Active");
    expect(PROJECT_STATUS_META.COMPLETED.label).toBe("Completed");
    expect(PROJECT_STATUS_META.CANCELLED.label).toBe("Cancelled");
    expect(PROJECT_STATUS_META.ACTIVE.badge).toBe("bg-blue-100 text-blue-700");
  });

  it("renvoie le refus de taux et les confirmations en anglais", () => {
    expect(parseHourlyRate("12,345")).toEqual({
      ok: false,
      error: "Invalid rate: enter an amount in euros, with at most 2 decimal places.",
    });
    expect(hourlyRateSuccessMessage("80.00", "120.00")).toBe("Hourly rate saved.");
    expect(hourlyRateSuccessMessage("0.00", "120.00")).toBe(
      "Hourly rate saved. Unbilled entries at €0 have been updated.",
    );
  });

  it("revient au français après restauration de la langue", async () => {
    await i18n.changeLanguage("fr");
    expect(PROJECT_STATUS_META.COMPLETED.label).toBe("Terminé");
    expect(parseHourlyRate("abc")).toEqual({ ok: false, error: HOURLY_RATE_INVALID_MESSAGE });
  });
});
