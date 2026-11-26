import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { BrandingFields } from "./branding-fields";

// Rendu HTML statique : les libellés, aides et noms accessibles suivent la langue active.

function render(logo: string): string {
  return renderToStaticMarkup(<BrandingFields logo={logo} brandColor="#112233" onChange={() => undefined} errors={{}} />);
}

describe("BrandingFields en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("écrit les libellés et les aides en anglais", () => {
    const html = render("");

    expect(html).toContain("Organisation logo");
    expect(html).toContain("URL of the image shown in the header of the client portal.");
    expect(html).toContain("Main colour");
    expect(html).toContain("Used for the header and the accents of the client portal.");
    expect(html).toContain('aria-label="Colour picker"');
    expect(html).toContain('aria-label="Colour as hexadecimal"');
    expect(html).not.toContain("Couleur");
  });

  it("nomme l'aperçu du logo en anglais pour une URL https", () => {
    expect(render("https://example.com/logo.png")).toContain('alt="Logo preview"');
  });
});
