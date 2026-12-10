// Normalisation des textes d'un relevé : clé de dédoublonnage, clé de rapprochement, texte stocké, compte masqué.

export const LABEL_MAX_LENGTH = 500;
export const PAYER_MAX_LENGTH = 140;

const MASK_VISIBLE_EDGE = 4;
const MASK_SHORT_LIMIT = 8;
const MASK_SHORT_VISIBLE_TAIL = 2;

/** Majuscules sans accents, forme de base commune aux deux normalisations. */
function upperWithoutAccents(raw: string): string {
  return raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
}

/** Clé de contenu pour l'empreinte : majuscules, sans accents, espaces et tirets retirés. */
export function normalizeLabel(raw: string): string {
  return upperWithoutAccents(raw).replace(/[\s\u00a0\u202f\-\u2010-\u2015\u2212]/g, "");
}

/** Clé de rapprochement : majuscules sans accents, séparateurs conservés (le rapprocheur contrôle les bornes de chiffres). */
export function normalizeForMatch(raw: string): string {
  return upperWithoutAccents(raw);
}

// Séparateurs d'espace d'abord (tabulation, retour à la ligne), puis caractères de contrôle restants et invisibles
// (zéro largeur, marques bidirectionnelles) retirés.
// eslint-disable-next-line no-control-regex -- le retrait des caractères de contrôle est le but de cette expression
const CONTROL_AND_INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Texte stocké : contrôles retirés, espaces réduits, rogné, borné à `max` caractères. */
export function cleanText(raw: string, max: number): string {
  const spaced = raw.replace(/[\t\n\r\f\v]/g, " ").replace(CONTROL_AND_INVISIBLE, "");
  let out = spaced.replace(/\s+/g, " ").trim().slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  // Une coupure au milieu d'une paire de substitution laisserait un demi-caractère.
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out.trim();
}

/**
 * Compte masqué pour l'affichage : 4 premiers et 4 derniers caractères de l'identifiant compacté, `*` entre les deux.
 * Un identifiant de 8 caractères ou moins devient 4 `*` suivis des 2 derniers.
 */
export function maskAccountId(raw: string): string {
  const compact = raw.replace(/[\s-]/g, "");
  if (compact.length <= MASK_SHORT_LIMIT) return `****${compact.slice(-MASK_SHORT_VISIBLE_TAIL)}`;
  const hidden = "*".repeat(compact.length - 2 * MASK_VISIBLE_EDGE);
  return `${compact.slice(0, MASK_VISIBLE_EDGE)}${hidden}${compact.slice(-MASK_VISIBLE_EDGE)}`;
}
