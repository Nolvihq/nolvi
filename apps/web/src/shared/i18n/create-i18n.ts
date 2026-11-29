import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { NAMESPACES, resources } from "./resources";

// Fabrique pure de l'instance i18n : aucun accès à window, document, localStorage ni navigator, pour
// qu'un spec en environnement node puisse l'importer sans effet de bord. La détection de la langue
// initiale vit dans le point d'entrée navigateur (src/i18n.ts).
export function createI18n(lng: "fr" | "en") {
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    lng,
    fallbackLng: "fr",
    ns: [...NAMESPACES],
    defaultNS: "common",
    resources,
    // Sûr uniquement parce que React échappe le rendu : ne jamais passer une chaîne traduite
    // à dangerouslySetInnerHTML (T-06-102).
    interpolation: { escapeValue: false },
    // Initialisation synchrone : les ressources sont déjà en mémoire.
    initAsync: false,
  });
  return instance;
}
