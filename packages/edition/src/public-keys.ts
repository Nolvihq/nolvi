// Table des clés publiques de production, par kid (D6) : SPKI DER en base64 (clé publique Ed25519).
//
// VIDE à dessein : tant que le propriétaire n'a pas fourni sa clé publique de production, aucune clé de licence ne valide
// en production et toutes les instances restent en édition libre. Action du propriétaire : générer la paire Ed25519 hors
// dépôt, garder la clé privée dans un gestionnaire de secrets, puis ajouter ici la clé publique avec son kid.
// Jamais de clé privée dans ce dépôt, tests compris : les specs génèrent une paire éphémère et injectent la clé publique.
export const PRODUCTION_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({});
