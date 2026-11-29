// Registre statique des catalogues du portail : un import par fichier locales/{fr,en}/<namespace>.json (pas de glob,
// l'inventaire reste lisible et vérifié par i18n.spec.tsx). Ajouter un namespace = ajouter ses deux fichiers ici.

import frCommon from "../../locales/fr/common.json";
import frPortal from "../../locales/fr/portal.json";
import enCommon from "../../locales/en/common.json";
import enPortal from "../../locales/en/portal.json";

export const NAMESPACES = ["common", "portal"] as const;

export type Namespace = (typeof NAMESPACES)[number];

const fr: Record<Namespace, object> = { common: frCommon, portal: frPortal };
const en: Record<Namespace, object> = { common: enCommon, portal: enPortal };

export const resources: Record<"fr" | "en", Record<Namespace, object>> = { fr, en };
