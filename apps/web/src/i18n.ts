import { i18n, detectInitialLanguage, readStoredLanguage, toAppLanguage } from "@/shared/i18n";

// Point d'entrée navigateur de l'i18n web (I18N-01), importé une fois par main.tsx avant le premier
// render. Les specs ne l'importent jamais : ils utilisent l'instance partagée initialisée en fr, car
// navigator.language vaut souvent en-US sous Node et ferait basculer les specs en anglais.
//
// Langue initiale : localStorage("kessel_lang"), puis navigator.language (fr* ou en*), puis fr.
// La langue par défaut de l'org s'applique ensuite via applyOrgLanguage (sans choix mémorisé).
// La bascule live se fait via useLang().switchLang() : changeLanguage + localStorage + PATCH.
// Le stockage local reste réservé à la bascule : une langue d'org ou de page publique ne devient
// jamais un choix mémorisé de l'utilisateur.

const LANG_COOKIE_MAX_AGE_SECONDS = 31_536_000; // un an

// Reflète la langue active dans le document : <html lang>, titre, et cookie lisible par l'API pour
// les fetch bruts qui ne passent pas par shared/api (valeur toujours fr ou en, jamais d'identifiant).
function syncDocumentLanguage(): void {
  const lang = toAppLanguage(i18n.language);
  document.documentElement.lang = lang;
  document.title = i18n.t("common:app.title");
  document.cookie = `kessel_lang=${lang}; path=/; max-age=${LANG_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
}

i18n.on("languageChanged", syncDocumentLanguage);

void i18n
  .changeLanguage(detectInitialLanguage({ stored: readStoredLanguage(), navigatorLanguage: navigator.language }))
  .then(syncDocumentLanguage);

export default i18n;
