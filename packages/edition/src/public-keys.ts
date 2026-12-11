// Table des clés publiques de production, par kid (D6) : SPKI DER en base64 (clé publique Ed25519).
//
// Clé nolvi-prod-2026-12 générée le 2026-12-10 hors dépôt ; la clé privée vit dans le gestionnaire de secrets du
// propriétaire. Rotation : ajouter la nouvelle clé sous un nouveau kid, signer les nouvelles licences avec elle, puis
// retirer l'ancienne quand plus aucune licence en cours ne l'utilise.
// Jamais de clé privée dans ce dépôt, tests compris : les specs génèrent une paire éphémère et injectent la clé publique.
export const PRODUCTION_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
  "nolvi-prod-2026-12": "MCowBQYDK2VwAyEAE4iyo2Ofrq1dlhf0l1dI8h9n1T9NB/Pxgx4Twwjwgig=",
});
