import { i18n } from "@/shared/i18n";

// Point d'entrée navigateur de l'i18n web (I18N-01), importé une fois par main.tsx avant le premier
// render. Les specs ne l'importent jamais : ils utilisent l'instance partagée initialisée en fr.
// Langue initiale : localStorage("kessel_lang"), sinon fr (la détection complète arrive avec language.ts).
// La bascule live se fait via useLang().switchLang() : changeLanguage + localStorage + PATCH.

const storedLang = typeof localStorage !== "undefined" ? localStorage.getItem("kessel_lang") : null;
void i18n.changeLanguage(storedLang === "en" ? "en" : "fr");

export default i18n;
