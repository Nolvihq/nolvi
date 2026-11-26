// Gabarits d'email de compte (plan 04-10, UI-SPEC Surface 11) : vérification et réinitialisation.
// Langue : celle de la requête qui a déclenché l'envoi (I18N-01, Q4), français par défaut. Aucune organisation
// n'existe encore, et aucune préférence de langue n'est stockée sur le compte.
// Aucune durée citée : les constantes de validité des liens (04-01) restent la seule source.
// Aucun I/O, aucun log : le lien est une donnée sensible (D-03).
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import type { MailLocale } from "./mail-helpers";
import { MESSAGES, type AccountLinkMessages } from "./messages";
import type { RenderedMail } from "./templates";

// Avant l'inscription il n'existe pas d'organisation : l'habillage est celui de Kessel.
const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

/** Objet : une seule ligne (défense en profondeur contre l'injection d'en-tête). */
function singleLine(subject: string): string {
  return subject.replace(/[\r\n]+/g, " ").trim();
}

function render(copy: AccountLinkMessages, url: string, locale: MailLocale): RenderedMail {
  const messages = MESSAGES[locale];
  const layout: LayoutOptions = {
    locale,
    branding: KESSEL_BRANDING,
    paragraphs: [messages.greeting, copy.body],
    cta: { label: copy.cta, url },
    linkFallback: messages.linkFallback(url),
    footer: copy.ignore,
  };
  return { subject: singleLine(copy.subject), html: renderLayout(layout), text: renderTextLayout(layout) };
}

export function renderVerifyEmail(data: { url: string }, locale: MailLocale = "fr"): RenderedMail {
  return render(MESSAGES[locale].verify, data.url, locale);
}

export function renderResetPasswordEmail(data: { url: string }, locale: MailLocale = "fr"): RenderedMail {
  return render(MESSAGES[locale].reset, data.url, locale);
}
