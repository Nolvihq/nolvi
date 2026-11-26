// Gabarit d'email « Votre accès à {nom} a été supprimé » (plan 04-19, UI-SPEC Surface 11, D-18) : envoyé aux
// membres d'une organisation supprimée par son owner. Langue : defaultLocale de l'org supprimée (I18N-01),
// français par défaut. Habillage « Kessel » (l'org n'existe plus).
// Aucun lien, aucun I/O, aucun log : le nom de l'org est une donnée de l'agence.
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import type { MailLocale } from "./mail-helpers";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

/** Une seule ligne : défense en profondeur contre l'injection d'en-tête par un nom d'org contenant CR/LF. */
function singleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function renderMembershipRemovedEmail(data: { orgName: string }, locale: MailLocale = "fr"): RenderedMail {
  const messages = MESSAGES[locale];
  const copy = messages.membershipRemoved;
  const orgName = singleLine(data.orgName);
  const layout: LayoutOptions = {
    locale,
    branding: KESSEL_BRANDING,
    paragraphs: [messages.greeting, copy.body(orgName)],
    footer: copy.footer,
  };
  return { subject: copy.subject(orgName), html: renderLayout(layout), text: renderTextLayout(layout) };
}
