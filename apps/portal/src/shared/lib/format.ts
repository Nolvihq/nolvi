import { i18n } from "@/shared/i18n";

// Formatage du portail fr / en (I18N-01). Les formateurs Intl sont construits À L'APPEL depuis la langue
// active, jamais à l'import : un formateur de module resterait figé dans la langue du chargement.
// Le cache est indexé par langue ET devise, donc il ne peut pas servir une langue à l'autre.
// Ce fichier est le seul du portail à porter les tags de locale.

type PortalLang = "fr" | "en";

const INTL_LOCALES: Record<PortalLang, string> = { fr: "fr-FR", en: "en-GB" };

// Devise utilisée quand l'API n'en renseigne pas.
const DEFAULT_CURRENCY = "EUR";

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

function activeLanguage(): PortalLang {
  return i18n.language === "en" ? "en" : "fr";
}

const currencyFormatters = new Map<string, Intl.NumberFormat>();

// Montant en centimes dans la devise du document, rendu selon la langue active.
export function formatMoney(amountCents: number, currency: string): string {
  const lang = activeLanguage();
  const cur = currency || DEFAULT_CURRENCY;
  const key = `${lang}|${cur}`;
  let formatter = currencyFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(INTL_LOCALES[lang], { style: "currency", currency: cur });
    currencyFormatters.set(key, formatter);
  }
  return formatter.format(amountCents / 100);
}

// Taille de fichier lisible : l'unité vient du catalogue (o, Ko, Mo en fr ; B, KB, MB en en).
export function formatFileSize(bytes: number): string {
  if (bytes < BYTES_PER_KB) return i18n.t("portal:files.size_bytes", { value: bytes });
  if (bytes < BYTES_PER_MB) return i18n.t("portal:files.size_kb", { value: (bytes / BYTES_PER_KB).toFixed(0) });
  return i18n.t("portal:files.size_mb", { value: (bytes / BYTES_PER_MB).toFixed(1) });
}
