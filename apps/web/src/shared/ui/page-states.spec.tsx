import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "@/shared/i18n";
import { ForbiddenCard, PageError } from "./page-states";

// Textes par défaut des états de page : ceux de common:states.*, dans la langue active.

describe("page-states en français", () => {
  it("PageError affiche les textes par défaut", () => {
    const html = renderToStaticMarkup(<PageError onRetry={() => undefined} />);
    expect(html).toContain("Impossible de charger les données.");
    expect(html).toContain("Vérifiez votre connexion et réessayez.");
    expect(html).toContain("Réessayer");
  });

  it("ForbiddenCard affiche les textes par défaut", () => {
    const html = renderToStaticMarkup(<ForbiddenCard />);
    expect(html).toContain("Accès réservé");
    expect(html).toContain("Cette page est réservée au propriétaire de l&#x27;organisation.");
  });

  it("les textes passés en props l'emportent sur les défauts", () => {
    const html = renderToStaticMarkup(<PageError onRetry={() => undefined} heading="Titre perso" retryLabel="Encore" />);
    expect(html).toContain("Titre perso");
    expect(html).toContain("Encore");
  });
});

describe("page-states en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("PageError affiche les textes anglais", () => {
    const html = renderToStaticMarkup(<PageError onRetry={() => undefined} />);
    expect(html).toContain("Could not load the data.");
    expect(html).toContain("Check your connection and try again.");
    expect(html).toContain("Try again");
  });

  it("ForbiddenCard affiche les textes anglais", () => {
    const html = renderToStaticMarkup(<ForbiddenCard />);
    expect(html).toContain("Restricted access");
    expect(html).toContain("Restricted to the organisation owner.");
  });
});
