// Gabarits d'email de compte (plan 04-10, UI-SPEC Surface 11) : vérification et réinitialisation.
// Français seulement : ils s'adressent au compte lui-même, dont l'interface est en français (U-17).
// Aucune durée citée : les constantes de validité des liens (04-01) restent la seule source.
// Aucun I/O, aucun log : le lien est une donnée sensible (D-03).
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

// Avant l'inscription il n'existe pas d'organisation : l'habillage est celui de Kessel.
const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

const COPY = {
  verify: {
    subject: "Confirmez votre adresse email",
    body: "Bienvenue sur Kessel. Confirmez votre adresse pour activer votre compte.",
    cta: "Confirmer mon adresse",
    ignore: "Si vous n'êtes pas à l'origine de cette inscription, ignorez cet email.",
  },
  reset: {
    subject: "Réinitialisez votre mot de passe",
    body: "Vous avez demandé à choisir un nouveau mot de passe.",
    cta: "Choisir un nouveau mot de passe",
    ignore: "Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe ne change pas.",
  },
} as const;

/** Objet : une seule ligne (défense en profondeur contre l'injection d'en-tête). */
function singleLine(subject: string): string {
  return subject.replace(/[\r\n]+/g, " ").trim();
}

function render(copy: (typeof COPY)[keyof typeof COPY], url: string): RenderedMail {
  const layout: LayoutOptions = {
    locale: "fr",
    branding: KESSEL_BRANDING,
    paragraphs: [MESSAGES.fr.greeting, copy.body],
    cta: { label: copy.cta, url },
    linkFallback: MESSAGES.fr.linkFallback(url),
    footer: copy.ignore,
  };
  return { subject: singleLine(copy.subject), html: renderLayout(layout), text: renderTextLayout(layout) };
}

export function renderVerifyEmail(data: { url: string }): RenderedMail {
  return render(COPY.verify, data.url);
}

export function renderResetPasswordEmail(data: { url: string }): RenderedMail {
  return render(COPY.reset, data.url);
}
