import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BrandingFields } from "./branding-fields";

// Rendu HTML statique : l'aperçu du logo n'affiche que des URL https.

function render(logo: string): string {
  return renderToStaticMarkup(<BrandingFields logo={logo} brandColor="#112233" onChange={() => undefined} errors={{}} />);
}

describe("BrandingFields : aperçu du logo", () => {
  it("affiche l'aperçu pour une URL https", () => {
    expect(render("https://exemple.fr/logo.png")).toContain('alt="Aperçu du logo"');
  });

  it("n'affiche aucun aperçu pour javascript:, data:, http:, ftp: ou une saisie sans schéma", () => {
    for (const logo of [
      "javascript:alert(1)", "data:image/svg+xml;base64,AAAA", "http://exemple.fr/logo.png", "ftp://exemple.fr/logo.png",
      "exemple.fr/logo.png", "",
    ]) {
      expect(render(logo)).not.toContain("<img");
    }
  });
});
