// Helpers purs des gabarits d'email : échappement, assainissement, locale, couleur, formats (PROD-06).
import { isValidBrandColor } from "@kessel/shared";

export type MailLocale = "fr" | "en";

export const CTA_FALLBACK_COLOR = "#0f172a";
const MIN_CTA_CONTRAST = 4.5;
const MAX_DISPLAY_NAME_LENGTH = 100;
const MAIL_TIME_ZONE = "Europe/Paris";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

/** Nom d'expéditeur : retire CR/LF/guillemets (injection d'en-tête, T-01-11), réduit les espaces, tronque. */
export function sanitizeDisplayName(name: string | null | undefined): string | undefined {
  if (!name) return undefined;
  const cleaned = name
    .replace(/[\r\n"]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
}

export function resolveMailLocale(input: string | null | undefined): MailLocale {
  return input && /^en(-|$)/i.test(input) ? "en" : "fr";
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => channelToLinear(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Fond du CTA : couleur de marque si contraste WCAG >= 4.5 avec le blanc, sinon slate-900. */
export function ctaBackground(brandColor: string | null | undefined): string {
  if (!brandColor || !isValidBrandColor(brandColor)) return CTA_FALLBACK_COLOR;
  const contrast = 1.05 / (relativeLuminance(brandColor) + 0.05);
  return contrast >= MIN_CTA_CONTRAST ? brandColor : CTA_FALLBACK_COLOR;
}

/** Logo d'agence : https uniquement (T-01-12). */
export function safeLogoUrl(logo: string | null | undefined): string | null {
  if (!logo) return null;
  try {
    const url = new URL(logo);
    return url.protocol === "https:" ? logo : null;
  } catch {
    return null;
  }
}

const INTL_LOCALE: Record<MailLocale, string> = { fr: "fr-FR", en: "en-GB" };

export function formatMailMoney(cents: number, locale: MailLocale): string {
  return new Intl.NumberFormat(INTL_LOCALE[locale], { style: "currency", currency: "EUR" }).format(cents / 100);
}

export function formatMailDate(date: Date, locale: MailLocale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    timeZone: MAIL_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}
