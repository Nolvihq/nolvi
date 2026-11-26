import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { autoStopMessage } from "./model";

// Toast du chrono arrêté automatiquement : il suit la langue active (I18N-01).

describe("autoStopMessage en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("annonce l'arrêt du chrono précédent en anglais", () => {
    expect(autoStopMessage({ entry: { durationMinutes: 90 }, truncated: false }, "Site Acme")).toBe(
      "Previous timer stopped: 1:30 on Site Acme.",
    );
  });

  it("signale la troncature à 24 h en anglais", () => {
    expect(autoStopMessage({ entry: { durationMinutes: 1440 }, truncated: true }, "Site Acme")).toBe(
      "Previous timer stopped: 24:00 on Site Acme. Duration capped at 24 h: check the entry.",
    );
  });
});
