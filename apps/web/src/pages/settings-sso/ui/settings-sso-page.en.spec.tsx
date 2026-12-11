import type { ButtonHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SsoProviderDto } from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { DeleteSsoDialog } from "./sso-detail-card";
import { SsoSettingsView } from "./settings-sso-page";
import { SsoForm } from "./sso-form";

// Rendu anglais de /settings/sso (SSO-01) : mêmes données que la spec française, assertions sur le catalogue anglais.
// Le portail Radix ne rend rien côté serveur : on le remplace par des conteneurs transparents (boîte de suppression).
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

const REDIRECT_URI = "https://nolvi.exemple.fr/api/auth/sso/callback/acme";
const ISSUER = "https://auth.exemple.fr/application/o/nolvi/";
const FRENCH_ACCENT = /[éèêàçùôî]/;

const provider: SsoProviderDto = {
  providerId: "acme",
  issuer: ISSUER,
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

describe("page SSO en anglais", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });
  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("lecture : fin de l'identifiant client, secret jamais affiché et rôle traduit", () => {
    const html = renderView({ kind: "read", provider, onEdit: vi.fn(), onDelete: vi.fn() });

    expect(html).toContain("Ends with a1b2");
    expect(html).toContain("Saved, never shown");
    expect(html).toContain("Member");
    expect(html).toContain("On, role Member");
    expect(html).toContain("Identity provider email");
    expect(html).toContain("Verification required");
    expect(html).toContain("Edit provider");
    expect(html).toContain("Delete provider");
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("lecture : un email de confiance affiche Accepted as is", () => {
    const html = renderView({ kind: "read", provider: { ...provider, trustIdpEmail: true } });

    expect(html).toContain("Accepted as is");
    expect(html).not.toContain("Verification required");
  });

  it("création : libellé et aide de la case de confiance en anglais (D10)", () => {
    const html = renderToStaticMarkup(
      <SsoForm mode="create" origin="https://nolvi.exemple.fr" isPending={false} submitError={null} onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );

    expect(html).toContain("Trust the identity provider&#x27;s email");
    expect(html).toContain("When unchecked, Nolvi accepts an address only if your provider declares it verified");
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("suppression : la phrase de déconnexion des membres et les boutons sont en anglais", () => {
    const html = renderToStaticMarkup(
      <DeleteSsoDialog providerId="acme" open isPending={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />,
    );

    expect(html).toContain("Members signed in through this SSO are signed out.");
    expect(html).toContain('<code class="font-mono">acme</code>');
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("suppression en attente : libellé anglais et boutons désactivés", () => {
    const html = renderToStaticMarkup(
      <DeleteSsoDialog providerId="acme" open isPending onOpenChange={vi.fn()} onConfirm={vi.fn()} />,
    );

    expect(html).toContain("Deleting…");
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(2);
  });

  it("modification : aides en anglais et aucun champ ne porte l'émetteur ni l'identifiant du fournisseur", () => {
    const html = renderToStaticMarkup(
      <SsoForm mode="edit" provider={provider} isPending={false} submitError={null} onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );
    const inputs = html.match(/<input[^>]*>/g) ?? [];

    expect(html).toContain("Current: ends with a1b2. Leave empty to keep it.");
    expect(html).toContain("Leave empty to keep the current secret.");
    expect(html).toContain(ISSUER);
    expect(inputs.some((input) => input.includes(`value="${ISSUER}"`) || input.includes('value="acme"'))).toBe(false);
    expect(html).not.toMatch(FRENCH_ACCENT);
  });

  it("modification : identity_locked affiche le texte anglais fixe, jamais le message du serveur", () => {
    const error = new ApiError(409, { code: "identity_locked", message: "MESSAGE BRUT DU SERVEUR" });
    const html = renderToStaticMarkup(
      <SsoForm mode="edit" provider={provider} isPending={false} submitError={error} onSubmit={vi.fn()} onCancel={vi.fn()} />,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("The client ID can no longer change");
    expect(html).not.toContain("MESSAGE BRUT DU SERVEUR");
  });
});
