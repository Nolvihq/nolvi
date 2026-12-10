import type { ButtonHTMLAttributes, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SsoDomainVerificationDto, SsoProviderDto } from "@nolvi/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { DomainVerificationCard, type DomainVerificationCardProps } from "./domain-verification-card";
import { SsoSettingsView } from "./settings-sso-page";
import { SsoForm } from "./sso-form";

// Preuve DNS des domaines dans /settings/sso (D9). Rendu statique : la carte est un composant de présentation, la
// page décide de la requête et du clic. Le portail Radix (boîte de suppression) est remplacé comme dans les autres specs.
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

const TOKEN = "jeton-txt-24-caracteres-x";
const PLUGIN_TEXT = "Unable to verify domain ownership for acme.fr. Try again later";
const FRENCH_ACCENT = /[éèêàçùôî]/;

const provider: SsoProviderDto = {
  providerId: "acme",
  issuer: "https://auth.exemple.fr/application/o/nolvi/",
  domains: ["nolvi.test", "acme.fr"],
  clientIdLastFour: "a1b2",
  jitEnabled: true,
  jitRole: "member",
  trustIdpEmail: false,
  domainVerified: false,
  redirectURI: "https://nolvi.exemple.fr/api/auth/sso/callback/acme",
};

const verification: SsoDomainVerificationDto = {
  value: TOKEN,
  records: [
    { domain: "nolvi.test", name: "_nolvi-sso-acme.nolvi.test" },
    { domain: "acme.fr", name: "_nolvi-sso-acme.acme.fr" },
  ],
};

const noop = () => undefined;

function cardProps(overrides: Partial<DomainVerificationCardProps> = {}): DomainVerificationCardProps {
  return {
    status: { kind: "ready", verification },
    domains: provider.domains,
    isVerifying: false,
    verifyError: null,
    onVerify: noop,
    ...overrides,
  };
}

function renderCard(overrides: Partial<DomainVerificationCardProps> = {}): string {
  return renderToStaticMarkup(<DomainVerificationCard {...cardProps(overrides)} />);
}

function renderRead(readProvider: SsoProviderDto, domainVerification?: DomainVerificationCardProps): string {
  return renderToStaticMarkup(<SsoSettingsView state={{ kind: "read", provider: readProvider, domainVerification }} />);
}

function renderDomainsHelp(mode: "create" | "edit"): string {
  const base = { isPending: false, submitError: null, onCancel: noop };
  return mode === "create"
    ? renderToStaticMarkup(<SsoForm mode="create" origin="https://nolvi.exemple.fr" onSubmit={noop} {...base} />)
    : renderToStaticMarkup(<SsoForm mode="edit" provider={provider} onSubmit={noop} {...base} />);
}

function count(html: string, fragment: string): number {
  return html.split(fragment).length - 1;
}

describe("preuve DNS : fournisseur non prouvé (FR)", () => {
  const html = renderRead(provider, cardProps());

  it("affiche le statut « À vérifier » en pastille neutre sur la carte de lecture", () => {
    expect(html).toContain("Vérification DNS");
    expect(html).toMatch(/bg-slate-100 text-slate-700[^"]*">À vérifier</);
  });

  it("place la carte de vérification sous la carte de lecture", () => {
    expect(html.indexOf("Vérification des domaines")).toBeGreaterThan(html.indexOf("Fournisseur SSO"));
  });

  it("montre chaque nom lu de l'API dans un champ en lecture seule, la valeur une seule fois et le type TXT", () => {
    expect(html).toMatch(/readOnly=""[^>]*value="_nolvi-sso-acme\.nolvi\.test"|value="_nolvi-sso-acme\.nolvi\.test"[^>]*readOnly=""/);
    expect(html).toMatch(/readOnly=""[^>]*value="_nolvi-sso-acme\.acme\.fr"|value="_nolvi-sso-acme\.acme\.fr"[^>]*readOnly=""/);
    expect(count(html, `value="${TOKEN}"`)).toBe(1);
    expect(html).toContain(">TXT<");
  });

  it("dit que la connexion SSO est refusée pour tout le monde avant la preuve, le mot de passe restant ouvert", () => {
    expect(html).toContain("la connexion par SSO est refusée pour tout le monde");
    expect(html).toContain("La connexion par mot de passe n&#x27;est pas touchée");
  });

  it("propose le bouton Vérifier actif et un bouton de copie nommé par domaine", () => {
    expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*>Vérifier<\/button>/);
    expect(html).toContain('aria-label="Copier le nom pour nolvi.test"');
    expect(html).toContain('aria-label="Copier le nom pour acme.fr"');
    expect(html).toContain('aria-label="Copier la valeur TXT"');
  });
});

describe("preuve DNS : fournisseur prouvé (FR)", () => {
  const html = renderRead({ ...provider, domainVerified: true });

  it("affiche « Vérifiés » en pastille verte et aucune carte de vérification", () => {
    expect(html).toMatch(/bg-green-100 text-green-700[^"]*">Vérifiés</);
    expect(html).not.toContain("Vérification des domaines");
  });
});

describe("preuve DNS : erreurs de vérification traduites (FR)", () => {
  it.each([
    [
      "échec qui nomme un domaine du fournisseur",
      new ApiError(400, { code: "domain_verification_failed", domain: "acme.fr", message: PLUGIN_TEXT }),
      "Enregistrement TXT introuvable ou différent pour acme.fr.",
    ],
    [
      "échec qui nomme un domaine hors de la liste",
      new ApiError(400, { code: "domain_verification_failed", domain: "evil.test", message: PLUGIN_TEXT }),
      "Enregistrement TXT introuvable ou différent. Vérifiez-le dans la zone DNS de chaque domaine",
    ],
    ["déjà vérifié", new ApiError(409, { code: "domain_already_verified" }), "Les domaines de ce fournisseur sont déjà vérifiés."],
    ["jeton expiré", new ApiError(409, { code: "domain_verification_expired" }), "Le jeton de vérification a expiré."],
    ["trop de tentatives", new ApiError(429, undefined), "Trop de tentatives."],
    ["non-owner", new ApiError(403, { message: "Forbidden" }), "Seul le propriétaire peut modifier le SSO."],
    ["panne", new ApiError(500, { message: PLUGIN_TEXT }), "Impossible de vérifier les domaines."],
  ])("%s : texte du catalogue en alerte, jamais le texte du serveur", (_label, verifyError, expected) => {
    const html = renderCard({ verifyError });

    expect(html).toContain('role="alert"');
    expect(html).toContain(expected);
    expect(html).not.toContain("Unable to verify domain ownership");
    expect(html).not.toContain("evil.test");
  });

  it("relie le bouton Vérifier au message d'erreur", () => {
    const html = renderCard({ verifyError: new ApiError(429, undefined) });

    expect(html).toContain('id="sso-verify-error"');
    expect(html).toContain('aria-describedby="sso-verify-error"');
  });
});

describe("preuve DNS : états de la carte (FR)", () => {
  it("pendant la vérification, le bouton est désactivé, occupé et dit « Vérification… »", () => {
    const html = renderCard({ isVerifying: true });

    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Vérification…<\/button>/);
    expect(html).toContain('aria-busy="true"');
  });

  it("au chargement, un squelette annoncé et pas de bouton Vérifier", () => {
    const html = renderCard({ status: { kind: "loading" } });

    expect(html).toMatch(/role="status"[^>]*aria-label="Chargement de l&#x27;enregistrement TXT"/);
    expect(html).not.toContain(">Vérifier<");
  });

  it("en échec de chargement, le message, un bouton Réessayer et pas de bouton Vérifier", () => {
    const html = renderCard({ status: { kind: "error", onRetry: noop } });

    expect(html).toContain("Impossible de charger l&#x27;enregistrement TXT à publier.");
    expect(html).toContain(">Réessayer<");
    expect(html).not.toContain(">Vérifier<");
  });
});

describe("preuve DNS : rappel dans le champ des domaines (FR)", () => {
  it("à la création, garde l'aide d'origine et annonce la preuve TXT après l'enregistrement", () => {
    const html = renderDomainsHelp("create");

    expect(html).toContain("Seules les adresses de ces domaines peuvent se connecter par SSO.");
    expect(html).toContain("vous prouverez chaque domaine par un enregistrement TXT DNS");
  });

  it("à la modification, dit qu'un changement de domaines demande une nouvelle preuve", () => {
    const html = renderDomainsHelp("edit");

    expect(html).toContain("Seules les adresses de ces domaines peuvent se connecter par SSO.");
    expect(html).toContain("demande une nouvelle preuve DNS");
  });
});

describe("preuve DNS : rendu anglais", () => {
  // Par cas, comme la spec anglaise de la page : la langue est remise à chaque test.
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    await i18n.changeLanguage("fr");
  });

  it("carte et statut en anglais, sans accent français dans la carte", () => {
    const card = renderCard();
    const page = renderRead(provider, cardProps());

    expect(page).toContain("DNS verification");
    expect(page).toMatch(/">To verify</);
    expect(card).toContain("Domain verification");
    expect(card).toContain("SSO sign-in is refused for everyone");
    expect(card).toContain('aria-label="Copy the name for acme.fr"');
    expect(card).toMatch(/>Verify<\/button>/);
    expect(card).not.toMatch(FRENCH_ACCENT);
    expect(renderRead({ ...provider, domainVerified: true })).toMatch(/">Verified</);
  });

  it("erreurs et états en anglais", () => {
    const failed = renderCard({
      verifyError: new ApiError(400, { code: "domain_verification_failed", domain: "acme.fr", message: PLUGIN_TEXT }),
    });

    expect(failed).toContain("TXT record not found or different for acme.fr.");
    expect(failed).not.toContain("Unable to verify domain ownership");
    expect(renderCard({ verifyError: new ApiError(409, { code: "domain_verification_expired" }) })).toContain(
      "The verification token expired.",
    );
    expect(renderCard({ isVerifying: true })).toContain(">Verifying…<");
    expect(renderCard({ status: { kind: "error", onRetry: noop } })).toContain("Could not load the TXT record to publish.");
    expect(renderDomainsHelp("edit")).toContain("asks for a new DNS proof");
  });
});
