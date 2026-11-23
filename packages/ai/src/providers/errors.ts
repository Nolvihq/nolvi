// providers/errors.ts : erreurs typées neutres, communes aux fournisseurs IA.
//
// Aucun message ne cite une clé, un brief ou un corps de réponse (T-05-09) : `AiProviderError` ne porte
// que le statut HTTP ou le code réseau, ce qui suffit à décider si le quota doit être rendu.

// Erreur de transport ou de service du fournisseur (jamais une sortie mal formée).
export class AiProviderError extends Error {
  readonly code: number | string;

  constructor(code: number | string) {
    super("Le fournisseur IA a renvoyé une erreur.");
    this.name = "AiProviderError";
    this.code = code;
  }
}

// Génération IA indisponible (fournisseur non configuré / appel impossible) : le contrôleur API la mappe en 503.
export class AiUnavailableError extends Error {
  constructor(message = "Génération IA indisponible.") {
    super(message);
    this.name = "AiUnavailableError";
  }
}
