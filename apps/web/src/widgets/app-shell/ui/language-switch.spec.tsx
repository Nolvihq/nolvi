import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { LanguageSwitch } from "./language-switch";

// Bascule FR / EN : groupe accessible, boutons nommés dans leur propre langue, effet sur l'organisation dit à l'écran.

const ORG_EFFECT_FR = "Cette langue s&#x27;applique aussi aux e-mails et aux documents de votre organisation.";
const ORG_EFFECT_EN = "This language also applies to your organisation&#x27;s emails and documents.";

function renderSwitch(): string {
  return renderToStaticMarkup(<LanguageSwitch />);
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("LanguageSwitch en français", () => {
  it("est un groupe nommé par le libellé de la bascule", () => {
    const html = renderSwitch();
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Langue de l&#x27;interface"');
  });

  it("garde les libellés visibles FR et EN, avec lang et nom dans la langue du bouton", () => {
    const html = renderSwitch();
    expect(html).toMatch(/<button[^>]*lang="fr"[^>]*aria-label="Français"[^>]*>FR<\/button>/);
    expect(html).toMatch(/<button[^>]*lang="en"[^>]*aria-label="English"[^>]*>EN<\/button>/);
  });

  it("marque FR comme actif et EN comme inactif", () => {
    const html = renderSwitch();
    expect(html).toMatch(/<button[^>]*lang="fr"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/<button[^>]*lang="en"[^>]*aria-pressed="false"/);
  });

  it("dit que la langue vaut aussi pour les e-mails et documents de l'organisation, relié au groupe", () => {
    const html = renderSwitch();
    expect(html).toContain(ORG_EFFECT_FR);
    expect(html).toMatch(/aria-describedby="language-switch-effect"/);
    expect(html).toMatch(/<span id="language-switch-effect" class="sr-only">/);
    expect(occurrences(html, "language-switch-effect")).toBe(2);
  });
});

describe("LanguageSwitch en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("nomme le groupe en anglais", () => {
    const html = renderSwitch();
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Interface language"');
  });

  it("garde lang et noms propres de chaque langue, et marque EN actif", () => {
    const html = renderSwitch();
    expect(html).toMatch(/<button[^>]*lang="fr"[^>]*aria-label="Français"[^>]*aria-pressed="false"/);
    expect(html).toMatch(/<button[^>]*lang="en"[^>]*aria-label="English"[^>]*aria-pressed="true"/);
  });

  it("annonce l'effet sur l'organisation en anglais", () => {
    expect(renderSwitch()).toContain(ORG_EFFECT_EN);
  });
});
