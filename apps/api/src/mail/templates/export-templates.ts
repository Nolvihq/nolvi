// Gabarit d'email de l'export RGPD (plan 04-16, UI-SPEC Surface 11) : « Votre export de données est prêt ».
// Français seulement, habillage « Kessel » : il s'adresse au demandeur, pas à un client de l'agence.
// Le lien mène à la page authentifiée /settings/data, jamais à l'archive (D-19, T-04-60) : l'appelant fournit
// cette URL, le gabarit n'en fabrique aucune. Aucun I/O, aucun log : l'URL et la date sont des données de l'org.
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { formatMailDate } from "./mail-helpers";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };

const COPY = {
  subject: "Votre export de données est prêt",
  body: (expiresOn: string) =>
    `L'export de votre organisation est prêt. Connectez-vous pour le télécharger avant le ${expiresOn}.`,
  cta: "Télécharger l'export",
  footer: "Vous recevez cet email car vous avez demandé l'export des données de votre organisation.",
} as const;

export function renderOrgExportReadyEmail(data: { expiresAt: Date; url: string }): RenderedMail {
  const layout: LayoutOptions = {
    locale: "fr",
    branding: KESSEL_BRANDING,
    paragraphs: [MESSAGES.fr.greeting, COPY.body(formatMailDate(data.expiresAt, "fr"))],
    cta: { label: COPY.cta, url: data.url },
    linkFallback: MESSAGES.fr.linkFallback(data.url),
    footer: COPY.footer,
  };
  return { subject: COPY.subject, html: renderLayout(layout), text: renderTextLayout(layout) };
}
