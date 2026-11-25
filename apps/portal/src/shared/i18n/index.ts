import { createI18n } from "./create-i18n";

// Instance partagée du portail, créée en `fr` à l'import et sans accès aux globaux du navigateur.
// Le point d'entrée navigateur (src/i18n.ts) applique ensuite la langue détectée.
export const i18n = createI18n("fr");

export default i18n;
