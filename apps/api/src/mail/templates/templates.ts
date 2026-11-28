// Gabarits d'email purs (data, locale) => { subject, html, text } — aucune I/O, aucun log (D-07, D-09).
import { formatVatRatePercent, type MissingLegalField } from "@kessel/shared";
import { renderLayout, renderTextLayout, type LayoutOptions, type MailBranding } from "./layout";
import { formatMailDate, formatMailMoney, type MailLocale } from "./mail-helpers";
import { MESSAGES } from "./messages";

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export interface InvoiceMailData {
  branding: MailBranding;
  invoiceNumber: string;
  amountTtcCents: number;
  dueDate: Date | null;
  payUrl: string | null;
  payLinkExpiresAt: Date | null;
  /** Date d'encaissement d'une facture d'acompte (G-03-6) ; absent ou null : gabarit générique. */
  depositCollectedAt?: Date | null;
}

export interface PortalMailData {
  branding: MailBranding;
  portalUrl: string;
}

export interface DepositDraftAlertMailData {
  branding: MailBranding;
  missing: readonly MissingLegalField[];
  /** Lien du brouillon ; null quand aucune origine n'est configurée : le mail part sans bouton ni lien (03 WR-04). */
  draftUrl: string | null;
  /** G-03-10 : budget illisible, TVA calculée au taux par défaut de l'org ; null sinon. */
  rateFallback: { vatRate: number } | null;
}

/** Objet : une seule ligne (défense en profondeur contre l'injection d'en-tête). */
function singleLine(subject: string): string {
  return subject.replace(/[\r\n]+/g, " ").trim();
}

function assemble(subject: string, layout: LayoutOptions): RenderedMail {
  return { subject: singleLine(subject), html: renderLayout(layout), text: renderTextLayout(layout) };
}

export function renderTestEmail(data: { branding: MailBranding }, locale: MailLocale): RenderedMail {
  const m = MESSAGES[locale];
  return assemble(m.testSubject, {
    locale,
    branding: data.branding,
    paragraphs: [m.greeting, m.testBody],
    footer: m.footer(data.branding.orgName),
  });
}

function renderInvoiceLike(
  data: InvoiceMailData,
  locale: MailLocale,
  kind: "invoice" | "reminder",
): RenderedMail {
  const m = MESSAGES[locale];
  const agency = data.branding.orgName;
  const bodyArgs = {
    agency,
    number: data.invoiceNumber,
    amount: formatMailMoney(data.amountTtcCents, locale),
    dueDate: data.dueDate ? formatMailDate(data.dueDate, locale) : null,
  };
  const isDeposit = kind === "invoice" && data.depositCollectedAt != null;
  const body = isDeposit
    ? m.depositInvoiceBody({
        agency,
        number: bodyArgs.number,
        amount: bodyArgs.amount,
        collectedAt: formatMailDate(data.depositCollectedAt as Date, locale),
      })
    : kind === "invoice"
      ? m.invoiceBody(bodyArgs)
      : m.reminderBody(bodyArgs);
  const paragraphs = [m.greeting, body];
  if (data.payUrl && data.payLinkExpiresAt) {
    paragraphs.push(m.linkValidUntil(formatMailDate(data.payLinkExpiresAt, locale)));
  }
  if (kind === "invoice") paragraphs.push(m.attachment);

  const invoiceSubject = isDeposit ? m.depositInvoiceSubject : m.invoiceSubject;
  const subject =
    kind === "invoice" ? invoiceSubject(data.invoiceNumber, agency) : m.reminderSubject(data.invoiceNumber);
  return assemble(subject, {
    locale,
    branding: data.branding,
    paragraphs,
    cta: data.payUrl ? { label: m.payCta, url: data.payUrl } : undefined,
    linkFallback: data.payUrl ? m.linkFallback(data.payUrl) : undefined,
    footer: m.footer(agency),
  });
}

export function renderInvoiceEmail(data: InvoiceMailData, locale: MailLocale): RenderedMail {
  return renderInvoiceLike(data, locale, "invoice");
}

export function renderReminderEmail(data: InvoiceMailData, locale: MailLocale): RenderedMail {
  return renderInvoiceLike(data, locale, "reminder");
}

export function renderPortalEmail(data: PortalMailData, locale: MailLocale): RenderedMail {
  const m = MESSAGES[locale];
  return assemble(m.portalSubject(data.branding.orgName), {
    locale,
    branding: data.branding,
    paragraphs: [m.greeting, m.portalBody],
    cta: { label: m.portalCta, url: data.portalUrl },
    linkFallback: m.linkFallback(data.portalUrl),
    footer: m.footer(data.branding.orgName),
  });
}

/** Taux en pourcentage : virgule décimale en français, point en anglais. */
function formatAlertRate(vatRate: number, locale: MailLocale): string {
  const fr = formatVatRatePercent(vatRate);
  return locale === "fr" ? fr : fr.replace(",", ".");
}

// D-02, D-04 : prévient l'owner qu'un acompte encaissé attend son identité légale et/ou la vérification du taux de
// TVA deviné (G-03-10). Les champs manquants sont des paragraphes (LayoutOptions n'a pas de liste) : chacun passe
// par l'échappement de renderLayout.
export function renderDepositDraftAlertEmail(data: DepositDraftAlertMailData, locale: MailLocale): RenderedMail {
  const m = MESSAGES[locale];
  const rate = data.rateFallback ? formatAlertRate(data.rateFallback.vatRate, locale) : null;
  const identityMissing = data.missing.length > 0;
  const fields = data.missing.map((item) => `- ${m.legalFieldLabel(item)}`);
  const rateOnly = rate !== null && !identityMissing;
  const subject = rateOnly ? m.depositRateFallbackSubject : m.depositAlertSubject;
  const paragraphs = rateOnly
    ? [m.greeting, m.depositRateFallbackBody(rate), m.depositRateFallbackCheck]
    : [
        m.greeting,
        m.depositAlertBody,
        m.depositAlertFieldsIntro,
        ...fields,
        ...(rate !== null ? [m.depositRateFallbackAlso(rate)] : []),
      ];
  return assemble(subject, {
    locale,
    branding: data.branding,
    paragraphs,
    // 03 WR-04 : sans URL absolue, ni bouton ni repli (un lien relatif serait mort dans une boîte mail).
    ...(data.draftUrl !== null
      ? { cta: { label: m.depositAlertCta, url: data.draftUrl }, linkFallback: m.linkFallback(data.draftUrl) }
      : {}),
    footer: m.footer(data.branding.orgName),
  });
}
