import { i18n } from "@/shared/i18n";
import { toAppLanguage, type AppLanguage } from "@/shared/i18n/language";
import { intlLocale } from "@/shared/lib/format";

// Liste ISO 3166-1 alpha-2 : France et Union européenne. Les noms viennent d'Intl.DisplayNames dans la
// langue active, pas d'une liste écrite en français.
const EU_COUNTRY_CODES = [
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU",
  "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK",
] as const;

// Un DisplayNames par langue, créé au premier appel (jamais à l'import : la langue peut changer).
const displayNamesCache = new Map<AppLanguage, Intl.DisplayNames>();

function displayNames(lang: AppLanguage): Intl.DisplayNames {
  let names = displayNamesCache.get(lang);
  if (!names) {
    names = new Intl.DisplayNames([intlLocale(lang)], { type: "region" });
    displayNamesCache.set(lang, names);
  }
  return names;
}

/** Nom du pays dans la langue active ; le code ISO lui-même si Intl ne le connaît pas. */
export function countryName(code: string): string {
  try {
    return displayNames(toAppLanguage(i18n.language)).of(code) ?? code;
  } catch {
    // Code mal formé (RangeError d'Intl) : l'appelant affiche le code tel quel.
    return code;
  }
}

// `label` est un getter : il est résolu à chaque lecture, donc à chaque rendu, dans la langue active.
export const EU_COUNTRIES: readonly { code: string; label: string }[] = EU_COUNTRY_CODES.map((code) => ({
  code,
  get label(): string {
    return countryName(code);
  },
}));
