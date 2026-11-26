import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { AiDraftBanner } from "./ai-draft-banner";

describe("bannière de brouillon IA", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("affiche le texte et le bouton de masquage en anglais", () => {
    const html = renderToStaticMarkup(<AiDraftBanner />);
    expect(html).toContain("AI-generated draft. Review and adjust it before sending.");
    expect(html).toContain('aria-label="Dismiss"');
    expect(html).not.toContain("Brouillon");
  });

  it("garde le texte français par défaut", async () => {
    await i18n.changeLanguage("fr");
    const html = renderToStaticMarkup(<AiDraftBanner />);
    expect(html).toContain("Brouillon généré par IA : relisez et ajustez avant d&#x27;envoyer.");
    expect(html).toContain('aria-label="Masquer"');
  });
});
