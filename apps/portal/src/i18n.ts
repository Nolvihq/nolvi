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

void i18n.changeLanguage(detectLang());

export default i18n;
