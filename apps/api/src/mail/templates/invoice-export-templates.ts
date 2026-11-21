// Gabarits d'email de l'export mensuel des factures (plan 04-18, UI-SPEC Surface 11, D-20) : « Vos factures de
// {mois année} », en deux variantes (archive jointe, ou lien quand elle dépasse le seuil de pièce jointe).
// Français seulement, habillage « Kessel » : l'email s'adresse à l'owner, pas à un client de l'agence.
// Le lien mène à la page authentifiée /settings/data, jamais à l'archive (D-19, T-04-68) : l'appelant fournit
// cette URL, le gabarit n'en fabrique aucune. Aucun I/O, aucun log.
// Les deux variantes rappellent que Kessel n'est pas l'archive légale de l'owner (D-16, D-20).
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { formatMailDate } from "./mail-helpers";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };
const LEGAL_REMINDER = "Conservez cette archive : Kessel n'est pas votre archive légale.";
const MIDDAY_UTC_HOUR = 12;

const COPY = {
  subject: (periodLabel: string) => `Vos factures de ${periodLabel}`,
  attachmentBody: (periodLabel: string) =>
    `Vous trouverez en pièce jointe les factures, avoirs et factures d'acompte émis en ${periodLabel} (PDF et Factur-X). ${LEGAL_REMINDER}`,
  linkBody: (periodLabel: string, expiresOn: string) =>
    `L'archive de vos factures de ${periodLabel} est trop volumineuse pour être jointe. Connectez-vous pour la télécharger avant le ${expiresOn}.`,
  cta: "Télécharger l'archive",
  footer: "Vous recevez cet email car l'export mensuel des factures est activé pour votre organisation.",
} as const;

/** « novembre 2026 » pour la période `AAAA-MM` (le mois civil de Paris ; midi UTC évite tout décalage de jour). */
export function formatPeriodLabel(period: string): string {
  const [year, month] = period.split("-").map(Number);
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(Date.UTC(year, month - 1, 1, MIDDAY_UTC_HOUR)),
  );
}

export function renderInvoicesMonthlyAttachmentEmail(data: { periodLabel: string }): RenderedMail {
  const layout: LayoutOptions = {
    locale: "fr",
    branding: KESSEL_BRANDING,
    paragraphs: [MESSAGES.fr.greeting, COPY.attachmentBody(data.periodLabel)],
    footer: COPY.footer,
  };
  return { subject: COPY.subject(data.periodLabel), html: renderLayout(layout), text: renderTextLayout(layout) };
}

export function renderInvoicesMonthlyLinkEmail(data: { periodLabel: string; expiresAt: Date; url: string }): RenderedMail {
  const layout: LayoutOptions = {
    locale: "fr",
    branding: KESSEL_BRANDING,
    paragraphs: [
      MESSAGES.fr.greeting,
      COPY.linkBody(data.periodLabel, formatMailDate(data.expiresAt, "fr")),
      LEGAL_REMINDER,
    ],
    cta: { label: COPY.cta, url: data.url },
    linkFallback: MESSAGES.fr.linkFallback(data.url),
    footer: COPY.footer,
  };
  return { subject: COPY.subject(data.periodLabel), html: renderLayout(layout), text: renderTextLayout(layout) };
}
