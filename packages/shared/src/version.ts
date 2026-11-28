// Version du produit montrée aux clients MCP : à incrémenter avec le tag de release, c'est l'unique source (05 IN-06).
// Les package.json restent à 0.0.0, ils ne peuvent pas servir de référence. Garde : tests/kessel-version.spec.ts échoue
// si un tag v* plus récent existe.
export const KESSEL_VERSION = "1.3.0";
