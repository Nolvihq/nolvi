import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { AutosaveIndicator } from "./autosave-indicator";

// Indicateur d'autosave : les trois états suivent la langue active (I18N-01).

describe("AutosaveIndicator en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it.each([
    ["saved", "Saved"],
    ["saving", "Saving…"],
    ["error", "Could not save, retrying…"],
  ] as const)("affiche l'état %s en anglais", (state, text) => {
    expect(renderToStaticMarkup(<AutosaveIndicator state={state} />)).toContain(text);
  });

  it("affiche l'état enregistré en français après retour à fr", async () => {
    await i18n.changeLanguage("fr");
    expect(renderToStaticMarkup(<AutosaveIndicator state="saved" />)).toContain("Enregistré");
  });
});
