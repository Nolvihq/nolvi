// Gabarit d'email de l'export RGPD (plan 04-16, UI-SPEC Surface 11) : « Votre export de données est prêt ».
// Langue : celle de l'organisation (defaultLocale, I18N-01), français par défaut. Habillage « Kessel » : il
// s'adresse au demandeur, pas à un client de l'agence.
// Le lien mène à la page authentifiée /settings/data, jamais à l'archive (D-19, T-04-60) : l'appelant fournit
// cette URL, le gabarit n'en fabrique aucune. Aucun I/O, aucun log : l'URL et la date sont des données de l'org.
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { formatMailDate, type MailLocale } from "./mail-helpers";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

export function renderOrgExportReadyEmail(
  data: { expiresAt: Date; url: string },
  locale: MailLocale = "fr",
): RenderedMail {
  const messages = MESSAGES[locale];
  const copy = messages.orgExportReady;
  const layout: LayoutOptions = {
    locale,
    branding: KESSEL_BRANDING,
    paragraphs: [messages.greeting, copy.body(formatMailDate(data.expiresAt, locale))],
    cta: { label: copy.cta, url: data.url },
    linkFallback: messages.linkFallback(data.url),
    footer: copy.footer,
  };
  return { subject: copy.subject, html: renderLayout(layout), text: renderTextLayout(layout) };
}
