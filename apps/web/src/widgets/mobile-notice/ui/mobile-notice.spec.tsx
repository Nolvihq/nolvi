import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MobileGate } from "./mobile-gate";
import { MobileNotice } from "./mobile-notice";

// Rendu HTML statique (pas de DOM) : le texte validé par Anis et la sortie de secours (déconnexion).

function renderNotice(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MobileNotice />
    </QueryClientProvider>,
  );
}

describe("MobileNotice", () => {
  it("annonce que la version mobile arrive, dans un seul h1", () => {
    const html = renderNotice();
    expect(html).toContain("La version mobile arrive bientôt");
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it("explique quoi utiliser en attendant", () => {
    expect(renderNotice()).toContain(
      "Kessel s&#x27;utilise pour l&#x27;instant sur un ordinateur ou une tablette. Reconnectez-vous depuis un écran plus large.",
    );
  });

  it("propose un bouton Se déconnecter (sortie de la session depuis un téléphone)", () => {
    expect(renderNotice()).toMatch(/<button[^>]*>Se déconnecter<\/button>/);
  });
});

function renderGate(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MobileGate>
        <main>Interface de l'application</main>
      </MobileGate>
    </QueryClientProvider>,
  );
}

describe("MobileGate", () => {
  it("montre la page mobile sous 768 px (md:hidden la masque dès md)", () => {
    expect(renderGate()).toMatch(/<div class="md:hidden"><main[^>]*>.*La version mobile arrive bientôt/);
  });

  it("masque l'interface sous 768 px sans la démonter (hidden md:contents), l'état survit à un redimensionnement", () => {
    expect(renderGate()).toContain('<div class="hidden md:contents"><main>Interface de l&#x27;application</main></div>');
  });
});
