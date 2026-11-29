import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { McpConsentContextDto } from "@kessel/shared";
import { ConsentScreen, type ConsentScreenProps, type ConsentState } from "./consent-page";

// Rendu statique (environnement node) de l'écran pur : chaque état du consentement a son texte exact (UI-SPEC S1).

const context = (overrides: Partial<McpConsentContextDto> = {}): McpConsentContextDto => ({
  clientName: "Claude",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  orgName: "Agence Dupont",
  role: "owner",
  requestedWrite: true,
  mcpEnabled: true,
  ...overrides,
});

const noop = () => undefined;

function render(state: ConsentState, overrides: Partial<ConsentScreenProps> = {}): string {
  return renderToStaticMarkup(
    <ConsentScreen
      state={state}
      context={context()}
      readOnly={false}
      onReadOnlyChange={noop}
      onDecide={noop}
      onRetry={noop}
      onNavigate={noop}
      {...overrides}
    />,
  );
}

const count = (html: string, text: string) => html.split(text).length - 1;

describe("ConsentScreen : demande prête", () => {
  it("affiche qui demande, vers quel hôte, pour quelle organisation et quel rôle", () => {
    const html = render("ready");

    expect(html).toContain("Autoriser Claude à accéder à Kessel ?");
    expect(html).toContain("Nom déclaré par l&#x27;application, non vérifié par Kessel.");
    expect(html).toContain("Retour vers");
    expect(html).toContain("claude.ai");
    expect(html).toContain("Agence Dupont");
    expect(html).toContain("Propriétaire");
  });

  it("liste les droits d'écriture, les trois limites et un seul bouton Autoriser", () => {
    const html = render("ready");

    expect(html).toContain("Cet assistant pourra");
    expect(html).toContain("Préparer des brouillons");
    expect(html).toContain("Cet assistant ne pourra jamais");
    expect(html).toContain("Aller au-delà de vos propres droits.");
    expect(count(html, ">Autoriser<")).toBe(1);
    expect(html).toContain("Assistants connectés");
  });

  it("masque les droits d'écriture quand la case Lecture seule est cochée", () => {
    const html = render("ready", { readOnly: true });

    expect(html).not.toContain("Préparer des brouillons");
    expect(html).toContain("Lire les propositions");
  });

  it("impose la lecture seule au lecteur, avec sa raison", () => {
    const html = render("ready", { context: context({ role: "viewer" }) });

    expect(html).toContain("Votre rôle de lecteur ne permet que la lecture.");
    expect(html).toContain('checked=""');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("Préparer des brouillons");
  });

  it("impose la lecture seule quand l'application ne demande que la lecture", () => {
    const html = render("ready", { context: context({ requestedWrite: false }) });

    expect(html).toContain("L&#x27;application demande uniquement la lecture.");
  });

  it("rend un nom contenant du HTML comme texte, sans balise", () => {
    const html = render("ready", { context: context({ clientName: "<img src=x onerror=1>" }) });

    expect(html).toContain("&lt;img src=x onerror=1&gt;");
    expect(html).not.toContain("<img");
  });
});

describe("ConsentScreen : soumission", () => {
  it("désactive Refuser et Autoriser pendant l'envoi", () => {
    const html = render("submitting");

    expect(html).toContain("Autorisation…");
    expect(count(html, 'disabled=""')).toBeGreaterThanOrEqual(3);
  });

  it("affiche l'erreur de soumission en alerte et garde les boutons actifs", () => {
    const html = render("submit-error", { readOnly: true });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Impossible d&#x27;enregistrer votre choix. Réessayez.");
    expect(html).toContain(">Autoriser<");
    expect(html).toContain('checked=""');
    expect(html).not.toContain('disabled=""');
  });

  it("annonce le retour vers l'hôte pendant la redirection", () => {
    expect(render("redirecting")).toContain("claude.ai");
    expect(render("redirecting")).toContain("Retour vers");
  });

  it("affiche l'écran terminal d'une connexion autorisée", () => {
    const html = render("done-accepted");

    expect(html).toContain("Connexion autorisée");
    expect(html).toContain("Vous pouvez fermer cet onglet et revenir à votre assistant.");
  });

  it("affiche l'écran terminal d'une connexion refusée", () => {
    const html = render("done-refused");

    expect(html).toContain("Connexion refusée");
    expect(html).toContain("Vous pouvez fermer cet onglet.");
  });
});

describe("ConsentScreen : chargement et refus", () => {
  it("n'affiche aucun bouton pendant le chargement", () => {
    expect(render("loading", { context: null })).not.toContain("<button");
  });

  it("propose Réessayer quand la demande ne se charge pas (réseau)", () => {
    const html = render("network-error", { context: null });

    expect(html).toContain("Impossible de charger la demande.");
    expect(html).toContain("Réessayer");
  });

  it("n'affiche jamais un message du serveur : code inconnu, texte générique", () => {
    const html = render("unknown-error", { context: null });

    expect(html).toContain("Une erreur est survenue. Réessayez.");
    expect(html).toContain("Réessayer");
  });

  it("affiche l'écran dédié d'une demande invalide ou expirée", () => {
    const html = render("invalid", { context: null });

    expect(html).toContain("Demande d&#x27;autorisation invalide ou expirée.");
    expect(html).toContain("Retournez dans votre assistant et relancez la connexion à Kessel.");
    expect(html).toContain("Ouvrir Kessel");
    expect(html).not.toContain(">Autoriser<");
  });

  it("affiche l'écran d'un compte sans organisation", () => {
    const html = render("no-org", { context: null });

    expect(html).toContain("Aucune organisation disponible");
    expect(html).toContain(
      "Terminez la configuration de votre compte dans Kessel, puis relancez la connexion depuis votre assistant.",
    );
    expect(html).toContain("Terminer la configuration");
    expect(html).not.toContain(">Autoriser<");
  });

  it("explique au non-owner que les connexions sont désactivées, sans bouton Autoriser", () => {
    const html = render("disabled", { context: context({ role: "member", mcpEnabled: false }) });

    expect(html).toContain("Connexions d&#x27;assistants désactivées");
    expect(html).toContain(
      "Le propriétaire de l&#x27;organisation a désactivé les connexions d&#x27;assistants IA. Demandez-lui de les réactiver.",
    );
    expect(html).toContain(">Refuser<");
    expect(html).not.toContain(">Autoriser<");
    expect(html).not.toContain("Ouvrir les réglages");
  });

  it("renvoie l'owner vers les réglages quand les connexions sont désactivées", () => {
    const html = render("disabled", { context: context({ role: "owner", mcpEnabled: false }) });

    expect(html).toContain("Vous avez désactivé les connexions d&#x27;assistants IA pour cette organisation.");
    expect(html).toContain("Ouvrir les réglages");
    expect(html).toContain('href="/settings/assistants"');
    expect(html).toContain(">Refuser<");
    expect(html).not.toContain(">Autoriser<");
  });

  it("dans un cadre intégré : message d'ouverture dans un onglet et aucun bouton", () => {
    const html = render("ready", { isFramed: true });

    expect(html).toContain(
      "Cet écran ne peut pas s&#x27;afficher dans une page intégrée. Ouvrez Kessel dans un onglet du navigateur.",
    );
    expect(html).not.toContain("<button");
  });
});
