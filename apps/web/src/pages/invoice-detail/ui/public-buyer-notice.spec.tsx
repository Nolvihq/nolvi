import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { PublicBuyerNotice } from "./public-buyer-notice";

// Rendu HTML statique de l'avis « client public » d'un brouillon (D-14) : le corps suit le mode serveur.

const TITLE = "Client public : à déposer sur Chorus Pro";
const BODY_MANUAL = "déposez-la vous-même sur Chorus Pro";
const BODY_VIA_PA = "par l&#x27;intermédiaire de votre plateforme";

describe("PublicBuyerNotice", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("fr");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("mode manual : titre et corps manuel, rôle status", () => {
    const html = renderToStaticMarkup(<PublicBuyerNotice mode="manual" />);
    expect(html).toContain(TITLE);
    expect(html).toContain(BODY_MANUAL);
    expect(html).not.toContain(BODY_VIA_PA);
    expect(html).toContain('role="status"');
  });

  it("mode via_pa : seul le corps change", () => {
    const html = renderToStaticMarkup(<PublicBuyerNotice mode="via_pa" />);
    expect(html).toContain(TITLE);
    expect(html).toContain(BODY_VIA_PA);
    expect(html).not.toContain(BODY_MANUAL);
  });

  it("mode null : rien n'est rendu", () => {
    expect(renderToStaticMarkup(<PublicBuyerNotice mode={null} />)).toBe("");
  });

  it("anglais : titre et corps manuel traduits", async () => {
    await i18n.changeLanguage("en");
    const html = renderToStaticMarkup(<PublicBuyerNotice mode="manual" />);
    expect(html).toContain("Public body client: to be filed on Chorus Pro");
    expect(html).toContain("file it yourself on Chorus Pro");
  });
});
