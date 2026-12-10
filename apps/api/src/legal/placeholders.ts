// Marqueurs laissés dans les modèles fournis par Nolvi et dans un fichier d'opérateur à moitié rempli.
// Une liste fermée : un lien Markdown « [texte](url) » ou une case « [x] » ne compte pas.
const PLACEHOLDER = /\[(?:(?:à compléter|durée à compléter|to be completed|duration to be completed)[^\]]*|nom de l'opérateur|adresse de contact|adresse|operator name|contact address|address)\](?!\()/i;

export function hasUnfilledPlaceholder(markdown: string): boolean {
  return PLACEHOLDER.test(markdown);
}

// Texte servi en production à la place d'un texte à trous. Aucune promesse juridique : il dit seulement que
// l'opérateur n'a pas encore publié ce document.
export const NEUTRAL_TEXT = {
  fr: {
    terms: "# Conditions d'utilisation\n\nL'opérateur de cette instance n'a pas encore publié ses conditions d'utilisation. Contactez-le pour les obtenir.\n",
    privacy: "# Politique de confidentialité\n\nL'opérateur de cette instance n'a pas encore publié sa politique de confidentialité. Contactez-le pour l'obtenir.\n",
  },
  en: {
    terms: "# Terms of use\n\nThe operator of this instance has not published its terms of use yet. Contact the operator to get them.\n",
    privacy: "# Privacy policy\n\nThe operator of this instance has not published its privacy policy yet. Contact the operator to get it.\n",
  },
} as const;
