import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PublicSsoConfigDto } from "@nolvi/shared";
import { SsoFailedNotice, SsoSignInView, type SsoStartStatus } from "./sso-sign-in";

const UN_FOURNISSEUR: PublicSsoConfigDto = { available: true, providerId: "acme" };
const PLUSIEURS: PublicSsoConfigDto = { available: true };

interface Options {
  status?: SsoStartStatus;
  open?: boolean;
  idValue?: string;
}

function rendre(config: PublicSsoConfigDto | undefined, { status = "idle", open = false, idValue = "" }: Options = {}): string {
  return renderToStaticMarkup(
    <SsoSignInView
      config={config}
      status={status}
      onStart={() => undefined}
      open={open}
      idValue={idValue}
      onOpenChange={() => undefined}
      onIdChange={() => undefined}
    />,
  );
}

function boutonValider(html: string): string {
  const balise = /<button[^>]*type="submit"[^>]*>/.exec(html);
  if (balise === null) throw new Error("bouton de validation introuvable");
  return balise[0];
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
    const html = rendre(UN_FOURNISSEUR, { status: "pending" });

    expect(html).toContain("Redirection…");
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain("Se connecter avec le SSO");
  });

  it("montre un bloc d'alerte au message fixe et laisse le bouton actif après un échec", () => {
    const html = rendre(UN_FOURNISSEUR, { status: "error" });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Impossible de démarrer la connexion SSO. Réessayez ou utilisez votre mot de passe.");
    expect(html).toContain("Se connecter avec le SSO");
    expect(html).not.toContain('disabled=""');
  });
});

describe("SsoSignInView, mode plusieurs fournisseurs", () => {
  it("replie le panneau : le bouton annonce aria-expanded=false et aria-controls", () => {
    const html = rendre(PLUSIEURS);

    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="sso-id-panel"');
    expect(html).not.toContain("<input");
  });

  it("déplie le panneau avec un champ identifiant configuré pour un identifiant d'organisation", () => {
    const html = rendre(PLUSIEURS, { open: true });

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('id="sso-id-panel"');
    expect(html).toContain('maxLength="32"');
    expect(html).toContain('autoComplete="organization"');
    expect(html).toContain('autoCapitalize="none"');
    expect(html).toContain('spellCheck="false"');
    expect(html).toContain("Identifiant SSO de votre organisation");
    expect(html).toContain("Demandez-le au propriétaire de votre organisation.");
    expect(html).toContain("Continuer avec le SSO");
  });

  it("désactive la validation tant que l'identifiant ne respecte pas le format, sans message de format", () => {
    const html = rendre(PLUSIEURS, { open: true, idValue: "ab" });

    expect(boutonValider(html)).toContain('disabled=""');
    expect(html).not.toMatch(/3 à 32|minuscules|caractères|invalide/i);
    expect(html).not.toContain('role="alert"');
  });

  it("active la validation pour un identifiant valide", () => {
    const html = rendre(PLUSIEURS, { open: true, idValue: "acme" });

    expect(boutonValider(html)).not.toContain('disabled=""');
    expect(html).toContain('value="acme"');
  });

  it("désactive la validation et l'annonce occupée pendant le démarrage", () => {
    const html = rendre(PLUSIEURS, { open: true, idValue: "acme", status: "pending" });

    expect(boutonValider(html)).toContain('disabled=""');
    expect(html).toContain("Redirection…");
  });

  it("montre le message d'échec unique et garde la valeur saisie", () => {
    const html = rendre(PLUSIEURS, { open: true, idValue: "acme-2", status: "error" });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Connexion SSO impossible. Vérifiez l&#x27;identifiant ou utilisez votre mot de passe.");
    expect(html).toContain('value="acme-2"');
    expect(boutonValider(html)).not.toContain('disabled=""');
  });
});

describe("SsoFailedNotice", () => {
  it("affiche un seul bloc d'alerte au texte du catalogue, sans rien lire dans l'URL", () => {
    const html = renderToStaticMarkup(<SsoFailedNotice />);

    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain(
      "La connexion par SSO a échoué. Vérifiez que votre compte est autorisé pour cette organisation, ou connectez-vous avec votre mot de passe.",
    );
  });
});
