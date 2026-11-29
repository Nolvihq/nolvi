import { i18n } from "./instance";

// Résolution de la langue de l'interface (I18N-01). Toute valeur venant du stockage, du navigateur ou
// de l'org est réduite à "fr" | "en" avant usage : ni l'en-tête Accept-Language ni le cookie ne portent
// une chaîne brute (T-06-101).

export type AppLanguage = "fr" | "en";

export const LANG_STORAGE_KEY = "kessel_lang";

function isAppLanguage(value: unknown): value is AppLanguage {
  return value === "fr" || value === "en";
}

// Même règle que resolveMailLocale côté API : "en*" donne en, tout le reste donne fr.
export function toAppLanguage(input: string | null | undefined): AppLanguage {
  return input?.toLowerCase().startsWith("en") ? "en" : "fr";
}

// Choix explicite de l'utilisateur (bascule du tableau de bord), null s'il n'y en a pas ou si le
// stockage est indisponible (spec node, navigation privée).
export function readStoredLanguage(): AppLanguage | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const stored = localStorage.getItem(LANG_STORAGE_KEY);
    return isAppLanguage(stored) ? stored : null;
  } catch {
    // Accès au stockage refusé : pas de choix mémorisé.
    return null;
  }
}

interface InitialLanguageInput {
  stored: string | null | undefined;
  navigatorLanguage: string | null | undefined;
}

// Ordre avant connexion : choix mémorisé, puis navigator.language (fr* ou en* seulement), puis fr.
export function detectInitialLanguage({ stored, navigatorLanguage }: InitialLanguageInput): AppLanguage {
  if (isAppLanguage(stored)) return stored;
  const tag = navigatorLanguage?.toLowerCase() ?? "";
  if (tag.startsWith("en")) return "en";
  return "fr";
}

// Langue par défaut de l'org (tableau de bord, pages publiques) : appliquée seulement s'il n'y a pas
// de choix mémorisé, et jamais persistée (elle ne devient pas un choix de l'utilisateur).
export async function applyOrgLanguage(orgLocale: string | null | undefined): Promise<void> {
  if (readStoredLanguage() !== null) return;
  await i18n.changeLanguage(toAppLanguage(orgLocale));
}

export function languageHeaders(): { "Accept-Language": AppLanguage } {
  return { "Accept-Language": toAppLanguage(i18n.language) };
}
