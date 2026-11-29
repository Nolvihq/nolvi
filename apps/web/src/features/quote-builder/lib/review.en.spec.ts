import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { reviewNoticeText } from "./review";

// Notice « à vérifier » du constructeur de devis en anglais (I18N-01) : le texte suit la langue active,
// avec le singulier pour 1 ligne et le pluriel au-delà.

describe("reviewNoticeText en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("renvoie null pour 0 ligne", () => {
    expect(reviewNoticeText(0)).toBeNull();
  });

  it("utilise le singulier pour 1 ligne", () => {
    expect(reviewNoticeText(1)).toBe(
      "1 line to review: price suggested by an assistant, outside your price list.",
    );
  });

  it("utilise le pluriel pour 3 lignes", () => {
    expect(reviewNoticeText(3)).toBe(
      "3 lines to review: prices suggested by an assistant, outside your price list.",
    );
  });

  it("revient au français quand la langue repasse à fr", async () => {
    await i18n.changeLanguage("fr");
    expect(reviewNoticeText(1)).toBe(
      "1 ligne à vérifier : prix proposé par un assistant, hors de votre grille tarifaire.",
    );
  });
});
