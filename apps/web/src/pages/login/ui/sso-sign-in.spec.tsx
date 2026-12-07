import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublicSsoConfigDto } from "@nolvi/shared";
import { SsoSignInView, type SsoStartStatus } from "./sso-sign-in";

const UN_FOURNISSEUR: PublicSsoConfigDto = { available: true, providerId: "acme" };

function rendre(config: PublicSsoConfigDto | undefined, status: SsoStartStatus = "idle"): string {
  return renderToStaticMarkup(<SsoSignInView config={config} status={status} onStart={() => undefined} />);
}

describe("SsoSignInView, mode un fournisseur", () => {
  it("affiche le séparateur « ou » masqué aux lecteurs d'écran et un seul bouton sans champ d'identifiant", () => {
    const html = rendre(UN_FOURNISSEUR);

    expect(html).toContain("Se connecter avec le SSO");
    expect(html).toContain('<div class="flex items-center gap-4" aria-hidden="true">');
    expect(html).toContain(">ou</span>");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).not.toContain("<input");
  });

  it("n'affiche rien tant que la configuration est absente (chargement ou échec)", () => {
    expect(rendre(undefined)).toBe("");
  });

  it("n'affiche rien quand aucun fournisseur n'est disponible", () => {
    expect(rendre({ available: false })).toBe("");
  });

  it("désactive le bouton, l'annonce occupé et affiche « Redirection… » pendant le démarrage", () => {
    const html = rendre(UN_FOURNISSEUR, "pending");

    expect(html).toContain("Redirection…");
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("Se connecter avec le SSO");
  });

  it("montre un bloc d'alerte au message fixe et laisse le bouton actif après un échec", () => {
    const html = rendre(UN_FOURNISSEUR, "error");

    expect(html).toContain('role="alert"');
    expect(html).toContain("Impossible de démarrer la connexion SSO. Réessayez ou utilisez votre mot de passe.");
    expect(html).toContain("Se connecter avec le SSO");
    expect(html).not.toContain('disabled=""');
  });
});
