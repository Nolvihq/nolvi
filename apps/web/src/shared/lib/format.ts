import { i18n } from "@/shared/i18n";
import { toAppLanguage, type AppLanguage } from "@/shared/i18n/language";

// Formatage partagé fr / en (I18N-01). Les montants arrivent en chaînes décimales de l'API ; `Number()`
// ne sert qu'à l'AFFICHAGE (Intl), jamais à sommer ou comparer des montants.
// Les formateurs Intl sont construits À L'APPEL depuis la langue active, jamais à l'import : un
// formateur de module resterait figé dans la langue du chargement. Le cache est indexé par langue,
// donc il ne peut pas servir une langue à l'autre. Ce fichier est le seul à porter les tags de locale.

export const EM_DASH = "—";
export const MINUS_SIGN = "−"; // moins typographique (U+2212), pas le tiret-moins ASCII

const DISPLAY_TIME_ZONE = "Europe/Paris"; // une facture française a une date française, quelle que soit la langue

const INTL_LOCALES: Record<AppLanguage, string> = { fr: "fr-FR", en: "en-GB" };

export function intlLocale(lang: AppLanguage): string {
  return INTL_LOCALES[lang];
}

function activeLanguage(): AppLanguage {
  return toAppLanguage(i18n.language);
}

const numberFormatCache = new Map<string, Intl.NumberFormat>();
const dateFormatCache = new Map<string, Intl.DateTimeFormat>();

function numberFormat(kind: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const lang = activeLanguage();
  const key = `${lang}|${kind}`;
  let formatter = numberFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(intlLocale(lang), options);
    numberFormatCache.set(key, formatter);
  }
  return formatter;
}

function dateFormat(kind: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const lang = activeLanguage();
  const key = `${lang}|${kind}`;
  let formatter = dateFormatCache.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlLocale(lang), { timeZone: DISPLAY_TIME_ZONE, ...options });
    dateFormatCache.set(key, formatter);
  }
  return formatter;
}

function toFiniteNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isNaN(n) ? null : n;
}

export function formatEur(value: string | number | null | undefined): string {
  const n = toFiniteNumber(value);
  if (n === null) return EM_DASH;
  const formatter = numberFormat("eur", { style: "currency", currency: "EUR" });
  return n < 0 ? `${MINUS_SIGN}${formatter.format(Math.abs(n))}` : formatter.format(n);
}

// Les options variables entrent dans la clé du cache : deux appels aux options différentes ne partagent pas un formateur.
export function formatNumber(value: number, options: Intl.NumberFormatOptions = {}): string {
  return numberFormat(`number:${JSON.stringify(options)}`, options).format(value);
}

// `ratio` est une fraction (0.2 donne 20 %), jamais un pourcentage déjà multiplié.
export function formatPercent(ratio: number, maximumFractionDigits = 1): string {
  return numberFormat(`percent:${maximumFractionDigits}`, { style: "percent", maximumFractionDigits }).format(ratio);
}

export function formatHours(hours: number): string {
  return `${formatNumber(hours, { maximumFractionDigits: 2 })} h`;
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(iso: string | Date | null | undefined): string {
  const date = toDate(iso);
  if (!date) return EM_DASH;
  return dateFormat("date", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

export function formatDateLong(iso: string | Date | null | undefined): string {
  const date = toDate(iso);
  if (!date) return EM_DASH;
  return dateFormat("date-long", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

export function formatDateTime(iso: string | Date | null | undefined): string {
  const date = toDate(iso);
  if (!date) return EM_DASH;
  return dateFormat("date-time", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
