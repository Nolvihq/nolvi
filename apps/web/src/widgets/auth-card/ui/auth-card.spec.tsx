import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AuthCard } from "./auth-card";

// Les écrans hors AppShell (assistant d'onboarding, acceptation des CGU, connexion, mot de passe oublié)
// n'ont que la carte : elle porte le repère principal de la page (axe landmark-one-main et region, G6).
describe("AuthCard : repère principal", () => {
  it("rend son contenu dans un élément main", () => {
    const html = renderToStaticMarkup(
      <AuthCard size="sm">
        <h1>Titre</h1>
      </AuthCard>,
    );

    expect(html).toMatch(/^<main[ >]/);
    expect(html).toContain("<h1>Titre</h1>");
  });
});
