import { i18n } from "@/shared/i18n";

// Point d'entrée navigateur de l'i18n du portail, importé une fois par main.tsx avant le premier render.
// Les specs ne comptent pas dessus : ils utilisent l'instance partagée initialisée en fr par test-setup.ts,
// car jsdom annonce navigator.language en-US.

// Détecte la langue depuis localStorage (portal_lang) puis navigator.language.
// Valeurs acceptées : "fr" | "en" uniquement (guard explicite — T-7-11, T-06-104).
function detectLang(): "fr" | "en" {
  const stored = localStorage.getItem("portal_lang");
  if (stored === "fr" || stored === "en") return stored;
  if (navigator.language.startsWith("en")) return "en";
  return "fr";
}

const LANG_COOKIE_MAX_AGE_SECONDS = 31_536_000; // un an

// Reflète la langue active dans le document : <html lang>, titre et cookie portal_lang (valeur toujours
// fr ou en, jamais d'identifiant). Le portail ne modifie jamais la langue de l'org : le choix reste local.
function syncDocumentLanguage(): void {
  const lang = i18n.language === "en" ? "en" : "fr";
  document.documentElement.lang = lang;
  document.title = i18n.t("common:app.title");
  document.cookie = `portal_lang=${lang}; path=/; max-age=${LANG_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
}

i18n.on("languageChanged", syncDocumentLanguage);

void i18n.changeLanguage(detectLang()).then(syncDocumentLanguage);

export default i18n;
