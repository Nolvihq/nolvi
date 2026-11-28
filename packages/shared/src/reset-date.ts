import { ORG_TIMEZONE } from "./contracts/profitability";

const INTL_TAG = { fr: "fr-FR", en: "en-GB" } as const;

/**
 * Format unique de la date de remise à zéro d'un quota, partagé par l'API, le MCP et le web (05 IN-06) :
 * jour, mois en toutes lettres et année, heure de Paris. « 1er décembre 2026 » en français,
 * « 1 December 2026 » en anglais. Le formateur est construit à l'appel : la langue choisie à l'exécution compte.
 */
export function formatResetDate(resetAt: string, locale: "fr" | "en"): string {
  const formatted = new Intl.DateTimeFormat(INTL_TAG[locale], {
    timeZone: ORG_TIMEZONE,
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(resetAt));
  return locale === "fr" ? formatted.replace(/^1 /, "1er ") : formatted;
}
