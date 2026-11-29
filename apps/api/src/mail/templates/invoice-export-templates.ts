// Gabarits d'email de l'export mensuel des factures (plan 04-18, UI-SPEC Surface 11, D-20) : « Vos factures de
// {mois année} », en deux variantes (archive jointe, ou lien quand elle dépasse le seuil de pièce jointe).
// Langue : celle de l'organisation (defaultLocale, I18N-01), français par défaut. Habillage « Kessel » : l'email
// s'adresse à l'owner, pas à un client de l'agence.
// Le lien mène à la page authentifiée /settings/data, jamais à l'archive (D-19, T-04-68) : l'appelant fournit
// cette URL, le gabarit n'en fabrique aucune. Aucun I/O, aucun log.
// Les deux variantes rappellent que Kessel n'est pas l'archive légale de l'owner (D-16, D-20).
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { INTL_LOCALE, formatMailDate, type MailLocale } from "./mail-helpers";
import { MESSAGES } from "./messages";
import type { RenderedMail } from "./templates";

const KESSEL_BRANDING: MailBranding = { orgName: "Kessel", logo: null, brandColor: null };
const MIDDAY_UTC_HOUR = 12;

/** Libellé du mois pour la période `AAAA-MM`, dans la langue de l'email (le mois civil de Paris ; midi UTC évite tout décalage de jour). */
export function formatPeriodLabel(period: string, locale: MailLocale = "fr"): string {
  const [year, month] = period.split("-").map(Number);
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], { timeZone: "UTC", month: "long", year: "numeric" }).format(
    new Date(Date.UTC(year, month - 1, 1, MIDDAY_UTC_HOUR)),
  );
}

export function renderInvoicesMonthlyAttachmentEmail(
  data: { periodLabel: string },
  locale: MailLocale = "fr",
): RenderedMail {
  const messages = MESSAGES[locale];
  const copy = messages.invoicesMonthly;
  const layout: LayoutOptions = {
    locale,
    branding: KESSEL_BRANDING,
    paragraphs: [messages.greeting, copy.attachmentBody(data.periodLabel)],
    footer: copy.footer,
  };
  return { subject: copy.subject(data.periodLabel), html: renderLayout(layout), text: renderTextLayout(layout) };
}

export function renderInvoicesMonthlyLinkEmail(
  data: { periodLabel: string; expiresAt: Date; url: string },
  locale: MailLocale = "fr",
): RenderedMail {
  const messages = MESSAGES[locale];
  const copy = messages.invoicesMonthly;
  const layout: LayoutOptions = {
    locale,
    branding: KESSEL_BRANDING,
    paragraphs: [
      messages.greeting,
      copy.linkBody(data.periodLabel, formatMailDate(data.expiresAt, locale)),
      copy.legalReminder,
    ],
    cta: { label: copy.cta, url: data.url },
    linkFallback: messages.linkFallback(data.url),
    footer: copy.footer,
  };
  return { subject: copy.subject(data.periodLabel), html: renderLayout(layout), text: renderTextLayout(layout) };
}
