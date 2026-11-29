import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { brandColorInvalidMessage, brandingStepColorError } from "./model";

// Messages de l'assistant d'onboarding : résolus à l'appel, donc la langue active à ce moment-là fait foi.

describe("entities/access/model en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("renvoie l'erreur de couleur en anglais, sans accent français", () => {
    const message = brandingStepColorError("rouge");
    expect(message).toBe("Invalid format. Use a hexadecimal code (for example #4F46E5).");
    expect(message).not.toMatch(/[àâçéèêëîïôûù]/i);
  });

  it("ne signale rien pour une couleur valide ou vide", () => {
    expect(brandingStepColorError("#4F46E5")).toBeNull();
    expect(brandingStepColorError("")).toBeNull();
  });

  it("suit la langue au moment de l'appel, pas à l'import", async () => {
    expect(brandColorInvalidMessage()).toMatch(/^Invalid format/);
    await i18n.changeLanguage("fr");
    expect(brandColorInvalidMessage()).toBe("Format invalide. Utilisez un code hexadécimal (ex. #4F46E5).");
  });
});
