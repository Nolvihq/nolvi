// Point d'entrée de l'i18n partagé : instance node-safe initialisée en fr et helpers de langue.
export { i18n, default } from "./instance";
export {
  applyOrgLanguage,
  detectInitialLanguage,
  languageHeaders,
  readStoredLanguage,
  toAppLanguage,
  type AppLanguage,
} from "./language";
