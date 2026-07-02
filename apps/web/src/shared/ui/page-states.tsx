import { Button } from "./button";

// États de page réutilisables (DRY — code-review 2026-06-26).
// Avant : chaque page redéfinissait sa propre fonction ErrorState (~10 copies identiques).
// Les textes par défaut couvrent le cas courant ; override via props pour un libellé spécifique
// (ex. "Impossible de charger les projets.") ou de l'i18n (settings-vat passe t(...)).

interface PageErrorProps {
  onRetry: () => void;
  heading?: string;
  body?: string;
  retryLabel?: string;
}

export function PageError({
  onRetry,
  heading = "Impossible de charger les données.",
  body = "Vérifiez votre connexion et réessayez.",
  retryLabel = "Réessayer",
}: PageErrorProps) {
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="text-sm font-semibold text-red-600">{heading}</p>
      <p className="text-sm text-slate-500">{body}</p>
      <Button variant="outline" onClick={onRetry} className="mt-1">
        {retryLabel}
      </Button>
    </div>
  );
}
