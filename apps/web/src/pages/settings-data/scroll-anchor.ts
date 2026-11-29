// Ancres de la page « Données & RGPD » vers lesquelles l'URL peut faire défiler (liste blanche). Le hash est
// une entrée utilisateur : on ne le passe jamais tel quel à `getElementById`.
const SCROLL_ANCHORS: ReadonlySet<string> = new Set(["export-mensuel"]);

/** L'identifiant d'ancre autorisé contenu dans `hash` (`#export-mensuel`), sinon null. */
export function scrollAnchorOf(hash: string): string | null {
  if (!hash.startsWith("#")) return null;
  const id = hash.slice(1);
  return SCROLL_ANCHORS.has(id) ? id : null;
}
