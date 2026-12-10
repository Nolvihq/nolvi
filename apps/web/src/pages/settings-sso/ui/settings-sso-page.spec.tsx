import type { ButtonHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SsoProviderDto } from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { DeleteSsoDialog, RedirectUriField } from "./sso-detail-card";
import { SsoSettingsView } from "./settings-sso-page";
import { SsoForm, type SsoCreateFormProps, type SsoEditFormProps } from "./sso-form";

// Le portail Radix ne rend rien côté serveur : on le remplace par des conteneurs transparents pour lire le contenu
// de la boîte de suppression. Fermée, elle ne rend rien ; les boutons gardent leurs attributs (désactivation).
vi.mock("@/shared/ui/alert-dialog", () => {
  const Passthrough = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  const PassthroughButton = ({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  );
  return {
    AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) => (open ? <div>{children}</div> : null),
    AlertDialogContent: Passthrough,
    AlertDialogHeader: Passthrough,
    AlertDialogFooter: Passthrough,
    AlertDialogTitle: Passthrough,
    AlertDialogDescription: Passthrough,
    AlertDialogAction: PassthroughButton,
    AlertDialogCancel: PassthroughButton,
  };
});

// Lecture et accès réservé de /settings/sso (SSO-01, D6, D8). Rendu statique en français : les états sont des
// composants de présentation pilotés par props, la logique d'accès est dans useIsOwner et ssoSettingsQuery.

const REDIRECT_URI = "https://nolvi.exemple.fr/api/auth/sso/callback/acme";

const provider: SsoProviderDto = {
  providerId: "acme",
  issuer: "https://auth.exemple.fr/application/o/nolvi/",
  domains: ["nolvi.test", "acme.fr"],
  clientIdLastFour: "a1b2",
  jitEnabled: true,
  jitRole: "member",
  trustIdpEmail: false,
  domainVerified: true,
  redirectURI: REDIRECT_URI,
};

function renderView(state: Parameters<typeof SsoSettingsView>[0]["state"]): string {
  return renderToStaticMarkup(<SsoSettingsView state={state} />);
}

describe("SsoSettingsView : lecture avec un fournisseur", () => {
  const html = renderView({ kind: "read", provider });

  it("affiche le titre de la carte et les lignes du fournisseur", () => {
    expect(html).toContain("Fournisseur SSO");
    expect(html).toContain(">acme<");
    expect(html).toContain("https://auth.exemple.fr/application/o/nolvi/");
    expect(html).toContain("nolvi.test, acme.fr");
  });

  it("n'affiche que la fin de l'identifiant client et jamais le secret", () => {
    expect(html).toContain("Se termine par a1b2");
    expect(html).toContain("Enregistré, jamais affiché");
    const leaking = { ...provider, clientSecret: "S3CRET-A-NE-PAS-AFFICHER" } as SsoProviderDto;
    expect(renderView({ kind: "read", provider: leaking })).not.toContain("S3CRET-A-NE-PAS-AFFICHER");
  });

  it("affiche la pastille de création de comptes avec le rôle traduit", () => {
    expect(html).toContain("Activée, rôle Membre");
    expect(html).toContain("bg-green-100 text-green-700");
  });

  it("affiche la pastille neutre quand la création de comptes est désactivée", () => {
    const off = renderView({ kind: "read", provider: { ...provider, jitEnabled: false } });

    expect(off).toContain("Désactivée");
    expect(off).toContain("bg-slate-100 text-slate-700");
    expect(off).not.toContain("Activée, rôle");
  });

  it("affiche la règle sur l'email de l'IdP (D10)", () => {
    expect(html).toContain("Email de l&#x27;IdP");
    expect(html).toContain("Vérification exigée");
    expect(html).not.toContain("Accepté tel quel");
    const trusted = renderView({ kind: "read", provider: { ...provider, trustIdpEmail: true } });

    expect(trusted).toContain("Accepté tel quel");
    expect(trusted).not.toContain("Vérification exigée");
  });

  it("affiche l'adresse de redirection complète dans un champ en lecture seule", () => {
    expect(html).toContain(`value="${REDIRECT_URI}"`);
    expect(html).toMatch(/<input[^>]*readOnly=""|<input[^>]*readonly=""/);
    expect(html).toContain("Copier l&#x27;adresse de redirection");
  });

  it("enveloppe les valeurs longues sans élargir la carte", () => {
    expect(html).toContain("break-all");
    expect(html).toContain("min-w-0 break-words");
  });

  it("ne rend ni modifier ni supprimer sans callback", () => {
    expect(html).not.toContain("Modifier le fournisseur");
    expect(html).not.toContain("Supprimer le fournisseur");
  });

  it("rend modifier puis supprimer quand les callbacks sont donnés, supprimer en dernier", () => {
    const withActions = renderView({ kind: "read", provider, onEdit: vi.fn(), onDelete: vi.fn() });

    expect(withActions).toContain("Modifier le fournisseur");
    expect(withActions.indexOf("Supprimer le fournisseur")).toBeGreaterThan(withActions.indexOf("Modifier le fournisseur"));
  });
});

describe("SsoSettingsView : états sans fournisseur", () => {
  it("accès réservé : texte commun, aucune donnée de fournisseur", () => {
    const html = renderView({ kind: "forbidden" });

    expect(html).toContain("Accès réservé");
    expect(html).toContain("Cette page est réservée au propriétaire de l&#x27;organisation.");
    expect(html).not.toContain("acme");
    expect(html).not.toContain("Configurer le SSO");
  });

  it("vide : texte et bouton de configuration", () => {
    const html = renderView({ kind: "empty", onConfigure: vi.fn() });

    expect(html).toContain("Aucun fournisseur SSO configuré");
    expect(html).toContain("Une organisation a un seul fournisseur.");
    expect(html).toContain("Configurer le SSO");
  });

  it("erreur de chargement : titre de page et bouton Réessayer", () => {
    const html = renderView({ kind: "error", onRetry: vi.fn() });

    expect(html).toContain("Impossible de charger le réglage SSO.");
    expect(html).toContain("Réessayer");
  });

  it("chargement : squelette de 4 champs, sans formulaire", () => {
    const html = renderView({ kind: "loading" });

    expect(html.split("h-4 w-32").length - 1).toBe(4);
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Aucun fournisseur SSO configuré");
  });

  it("garde l'en-tête de page dans chaque état", () => {
    for (const state of [{ kind: "loading" }, { kind: "forbidden" }] as const) {
      expect(renderView(state)).toContain("Connexion SSO");
    }
  });
});

describe("RedirectUriField", () => {
  it("vide : texte d'invite et copie désactivée", () => {
    const html = renderToStaticMarkup(<RedirectUriField value="" />);

    expect(html).toContain("Saisissez un identifiant pour voir l&#x27;adresse.");
    expect(html).toMatch(/<button[^>]*disabled=""/);
  });

  it("renseigné : champ défilable en police mono et copie active", () => {
    const html = renderToStaticMarkup(<RedirectUriField value={REDIRECT_URI} />);

    expect(html).toContain("font-mono text-xs");
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });
});

// Formulaire de création (SSO-01, D3, D5, D6, T-02.2-34, T-02.2-36, T-02.2-37).
const ORIGIN = "https://nolvi.exemple.fr";

function renderForm(overrides: Partial<SsoCreateFormProps> = {}): string {
  return renderToStaticMarkup(
    <SsoForm mode="create" origin={ORIGIN} isPending={false} submitError={null} onSubmit={vi.fn()} onCancel={vi.fn()} {...overrides} />,
  );
}

describe("SsoForm : création", () => {
  const html = renderForm();

  it("identifiant limité à 32 caractères, en police mono, sans correction automatique", () => {
    expect(html).toContain('maxLength="32"');
    expect(html).toContain('autoCapitalize="none"');
    expect(html).toContain("Identifiant du fournisseur");
    expect(html).toContain("font-mono");
  });

  it("émetteur de type url, secret en new-password et jamais prérempli", () => {
    expect(html).toContain('type="url"');
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toMatch(/<input[^>]*type="password"[^>]*value=""|<input[^>]*value=""[^>]*type="password"/);
  });

  it("note d'origine de confiance en role=note avec le nom de la variable en code", () => {
    expect(html).toContain('role="note"');
    expect(html).toContain("<code");
    expect(html).toContain("BETTER_AUTH_TRUSTED_ORIGINS");
  });

  it("champ des domaines et boutons de création et d'annulation", () => {
    expect(html).toContain("Domaines de courriel autorisés");
    expect(html).toContain("Enregistrer le fournisseur");
    expect(html).toContain("Annuler la configuration");
  });

  it("interrupteur éteint par défaut : ni avertissement ni choix du rôle", () => {
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).not.toContain("Rôle des nouveaux comptes");
    expect(html).not.toContain("même si les inscriptions sont fermées");
  });

  it("case de confiance dans l'email de l'IdP décochée par défaut, avec son aide (D10)", () => {
    const input = (html.match(/<input[^>]*>/g) ?? []).find((tag) => tag.includes('id="sso-trust-idp-email"'));

    expect(input).toBeDefined();
    expect(input).toContain('type="checkbox"');
    expect(input).not.toContain('checked=""');
    expect(input).toContain('aria-describedby="sso-trust-idp-email-help"');
    expect(html).toContain('for="sso-trust-idp-email"');
    expect(html).toContain("Faire confiance à l&#x27;email de l&#x27;IdP");
    expect(html).toContain('id="sso-trust-idp-email-help"');
    expect(html).toContain("email_verified");
  });

  it("la case de confiance est placée sous les domaines et avant la création de comptes", () => {
    expect(html.indexOf("sso-domains")).toBeLessThan(html.indexOf("sso-trust-idp-email"));
    expect(html.indexOf("sso-trust-idp-email")).toBeLessThan(html.indexOf("sso-jit"));
  });

  it("aperçu de l'adresse vide sans identifiant valide : invite et copie désactivée", () => {
    expect(html).toContain("Saisissez un identifiant pour voir l&#x27;adresse.");
  });

  it("aperçu de l'adresse avec un identifiant valide", () => {
    const withId = renderForm({ initialValues: { providerId: "acme" } });

    expect(withId).toContain(`value="${ORIGIN}/api/auth/sso/callback/acme"`);
  });

  it("interrupteur allumé : avertissement ambre puis choix du rôle, sans propriétaire", () => {
    const on = renderForm({ initialValues: { jitEnabled: true } });

    expect(on).toContain('aria-checked="true"');
    expect(on).toContain("même si les inscriptions sont fermées");
    expect(on).toContain("text-amber-700");
    expect(on).toContain("Rôle des nouveaux comptes");
    expect(on).toContain("Jamais propriétaire.");
    expect(on).not.toContain("Propriétaire</");
    expect(on.indexOf("même si les inscriptions")).toBeLessThan(on.indexOf("Rôle des nouveaux comptes"));
  });

  it("le sélecteur de rôle est relié à son aide", () => {
    const on = renderForm({ initialValues: { jitEnabled: true } });

    expect(on).toContain('id="sso-jit-role"');
    expect(on).toContain('aria-describedby="sso-jit-role-help"');
  });
});

describe("SsoForm : erreur d'envoi et attente", () => {
  it("no_signing_keys : bloc alerte avec le texte fixe, émetteur invalide, message brut absent", () => {
    const error = new ApiError(400, { code: "no_signing_keys", message: "MESSAGE BRUT DU SERVEUR" });
    const html = renderForm({ submitError: error });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Le fournisseur ne publie aucune clé de signature.");
    expect(html).toMatch(/<input[^>]*id="sso-issuer"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*id="sso-issuer"/);
    expect(html).not.toContain("MESSAGE BRUT DU SERVEUR");
  });

  it("provider_id_taken : identifiant invalide, émetteur intact", () => {
    const html = renderForm({ submitError: new ApiError(409, { code: "provider_id_taken" }) });

    expect(html).toMatch(/<input[^>]*id="sso-provider-id"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*id="sso-provider-id"/);
    expect(html).not.toMatch(/<input[^>]*id="sso-issuer"[^>]*aria-invalid="true"/);
  });

  it("erreur inconnue : texte générique", () => {
    expect(renderForm({ submitError: new ApiError(500) })).toContain("Impossible d&#x27;enregistrer le fournisseur. Réessayez.");
  });

  it("aucun bloc alerte sans erreur", () => {
    expect(renderForm()).not.toContain('role="alert"');
  });

  it("en attente : bouton désactivé avec le libellé d'enregistrement", () => {
    const html = renderForm({ isPending: true });

    expect(html).toContain("Enregistrement…");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/);
  });
});

describe("SsoSettingsView : création", () => {
  it("rend le formulaire de création dans la page", () => {
    const html = renderToStaticMarkup(
      <SsoSettingsView
        state={{
          kind: "create",
          form: { mode: "create", origin: ORIGIN, isPending: false, submitError: null, onSubmit: vi.fn(), onCancel: vi.fn() },
        }}
      />,
    );

    expect(html).toContain("Configurer le SSO");
    expect(html).toContain("Enregistrer le fournisseur");
  });
});

// Formulaire de modification (SSO-01, D5, D6, T-02.2-46, T-02.2-47).
function renderEditForm(overrides: Partial<SsoEditFormProps> = {}): string {
  return renderToStaticMarkup(
    <SsoForm mode="edit" provider={provider} isPending={false} submitError={null} onSubmit={vi.fn()} onCancel={vi.fn()} {...overrides} />,
  );
}

// Vrai si un champ <input> porte exactement cette valeur (les autres balises ne comptent pas).
const hasInputValue = (html: string, value: string): boolean =>
  (html.match(/<input[^>]*>/g) ?? []).some((input) => input.includes(`value="${value}"`));

describe("SsoForm : modification", () => {
  const html = renderEditForm();

  it("titre et boutons propres à la modification", () => {
    expect(html).toContain("Modifier le fournisseur");
    expect(html).toContain("Enregistrer les modifications");
    expect(html).toContain("Annuler la modification");
    expect(html).not.toContain("Enregistrer le fournisseur");
  });

  it("identifiant et émetteur en texte en lecture seule, jamais en champ de saisie", () => {
    expect(html).toContain(">acme<");
    expect(html).toContain("https://auth.exemple.fr/application/o/nolvi/");
    expect(hasInputValue(html, "acme")).toBe(false);
    expect(hasInputValue(html, "https://auth.exemple.fr/application/o/nolvi/")).toBe(false);
    expect(html).not.toContain('id="sso-provider-id"');
    expect(html).not.toContain('id="sso-issuer"');
    expect(html).not.toContain('type="url"');
  });

  it("identifiant client et secret vides avec l'aide de conservation, secret jamais prérempli", () => {
    expect(html).toContain("Actuel : se termine par a1b2. Laissez vide pour le conserver.");
    expect(html).toContain("Laissez vide pour conserver le secret actuel.");
    expect(html).toMatch(/<input[^>]*id="sso-client-id"[^>]*value=""|<input[^>]*value=""[^>]*id="sso-client-id"/);
    expect(html).toMatch(/<input[^>]*type="password"[^>]*value=""|<input[^>]*value=""[^>]*type="password"/);
    expect(html).toContain('autoComplete="new-password"');
    expect(html).not.toContain("Collez le secret fourni");
  });

  it("domaines, interrupteur et rôle préremplis", () => {
    expect(hasInputValue(html, "nolvi.test, acme.fr")).toBe(true);
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("Rôle des nouveaux comptes");
  });

  it("la case de confiance reflète le fournisseur (D10)", () => {
    const isChecked = (page: string): boolean =>
      (page.match(/<input[^>]*>/g) ?? []).some((tag) => tag.includes('id="sso-trust-idp-email"') && tag.includes('checked=""'));

    expect(isChecked(html)).toBe(false);
    expect(isChecked(renderEditForm({ provider: { ...provider, trustIdpEmail: true } }))).toBe(true);
  });

  it("l'adresse de redirection vient du DTO, sans la note d'origine de confiance", () => {
    expect(html).toContain(`value="${REDIRECT_URI}"`);
    expect(html).not.toContain("BETTER_AUTH_TRUSTED_ORIGINS");
  });

  it("identity_locked : texte fixe dans le bloc alerte, identifiant client invalide, message brut absent", () => {
    const error = new ApiError(409, { code: "identity_locked", message: "MESSAGE BRUT DU SERVEUR" });
    const locked = renderEditForm({ submitError: error });

    expect(locked).toContain('role="alert"');
    expect(locked).toContain("L&#x27;identifiant client ne peut plus changer");
    expect(locked).toMatch(/<input[^>]*id="sso-client-id"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*id="sso-client-id"/);
    expect(locked).not.toContain("MESSAGE BRUT DU SERVEUR");
  });

  it("aucun bloc alerte sans erreur", () => {
    expect(html).not.toContain('role="alert"');
  });

  it("en attente : bouton désactivé avec le libellé d'enregistrement", () => {
    const pending = renderEditForm({ isPending: true });

    expect(pending).toContain("Enregistrement…");
    expect(pending).toMatch(/<button[^>]*type="submit"[^>]*disabled=""|<button[^>]*disabled=""[^>]*type="submit"/);
  });
});

describe("SsoSettingsView : modification", () => {
  it("rend le formulaire de modification dans la page", () => {
    const html = renderView({
      kind: "edit",
      form: { mode: "edit", provider, isPending: false, submitError: null, onSubmit: vi.fn(), onCancel: vi.fn() },
    });

    expect(html).toContain("Enregistrer les modifications");
    expect(html).not.toContain("Supprimer le fournisseur");
  });
});

// Suppression (SSO-01, D8, UI-SPEC A11, T-02.2-48).
function renderDeleteDialog(overrides: Partial<Parameters<typeof DeleteSsoDialog>[0]> = {}): string {
  return renderToStaticMarkup(
    <DeleteSsoDialog providerId="acme" open isPending={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} {...overrides} />,
  );
}

describe("DeleteSsoDialog", () => {
  const html = renderDeleteDialog();

  it("titre, identifiant du fournisseur dans un élément code et phrase de déconnexion des membres", () => {
    expect(html).toContain("Supprimer le fournisseur SSO ?");
    expect(html).toContain('<code class="font-mono">acme</code>');
    expect(html).toContain("Les membres connectés par ce SSO sont déconnectés.");
  });

  it("bouton d'annulation Conserver le fournisseur et action teintée en rouge", () => {
    expect(html).toContain("Conserver le fournisseur");
    expect(html).toMatch(/<button[^>]*class="[^"]*bg-red-50 text-red-700[^"]*"[^>]*>Supprimer le fournisseur<\/button>/);
  });

  it("fermée : rien n'est rendu", () => {
    expect(renderDeleteDialog({ open: false })).toBe("");
  });

  it("en attente : les deux boutons sont désactivés et l'action indique la suppression en cours", () => {
    const pending = renderDeleteDialog({ isPending: true });
    const buttons = pending.match(/<button[^>]*>/g) ?? [];

    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toContain('disabled=""');
    expect(pending).toContain("Suppression…");
  });

  it("hors attente : aucun bouton désactivé", () => {
    expect(html).not.toContain('disabled=""');
  });
});

describe("SsoSettingsView : suppression", () => {
  it("la carte rend la boîte de suppression quand elle est pilotée par la page", () => {
    const deleteDialog = { open: true, isPending: false, onOpenChange: vi.fn(), onConfirm: vi.fn() };
    const html = renderView({ kind: "read", provider, onEdit: vi.fn(), onDelete: vi.fn(), deleteDialog });

    expect(html).toContain("Supprimer le fournisseur SSO ?");
    expect(html).toContain("Modifier le fournisseur");
  });

  it("sans pilotage de la page, la carte ne rend aucune boîte", () => {
    expect(renderView({ kind: "read", provider, onEdit: vi.fn(), onDelete: vi.fn() })).not.toContain("Supprimer le fournisseur SSO ?");
  });
});
