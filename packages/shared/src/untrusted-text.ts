// Assainissement des textes de tiers (briefs, noms d'applications OAuth déclarés, résultats d'outils MCP) avant
// qu'ils entrent dans un prompt, un écran de consentement ou une réponse à un assistant : retire les caractères
// invisibles qui peuvent cacher des instructions. Pur, sans dépendance, sans log (le texte peut être confidentiel).

// U+200B-200F (largeur nulle, marques directionnelles), U+202A-202E (bidi), U+2060-2064 (joiners invisibles),
// U+2066-2069 (isolats bidi), U+FEFF (BOM), U+E0000-E007F (tags Unicode), contrôles C0/C1 hors \n et \t.
export const UNTRUSTED_TEXT_PATTERN =
  // Les contrôles dans la classe sont le but même du motif.
  // eslint-disable-next-line no-control-regex
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u0000-\u0008\u000B-\u001F\u007F-\u009F]/gu;

const ELLIPSIS = "…";

// `sanitized` vaut vrai si un caractère a été retiré ou si le texte a été tronqué (la normalisation NFC seule ne compte pas).
export function sanitizeUntrustedText(value: string, maxChars: number): { text: string; sanitized: boolean } {
  const normalized = value.normalize("NFC");
  const cleaned = normalized.replace(UNTRUSTED_TEXT_PATTERN, "");
  const removed = cleaned.length !== normalized.length;
  // Découpe par points de code : une paire de substitution n'est jamais coupée en deux.
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= maxChars) return { text: cleaned, sanitized: removed };
  return { text: `${codePoints.slice(0, Math.max(0, maxChars - 1)).join("")}${ELLIPSIS}`, sanitized: true };
}
