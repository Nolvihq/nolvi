import { Lock, type LucideIcon } from "lucide-react";
import { Button } from "./button";
import { Skeleton } from "./skeleton";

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

interface ForbiddenCardProps {
  icon?: LucideIcon;
  heading?: string;
  body?: string;
}

export function ForbiddenCard({
  icon: Icon = Lock,
  heading = "Accès réservé",
  body = "Cette page est réservée au propriétaire de l'organisation.",
}: ForbiddenCardProps) {
  return (
    <div className="flex max-w-xl flex-col items-center gap-2 rounded-lg border border-slate-200 bg-white p-4 text-center">
      <Icon className="h-10 w-10 text-slate-300" aria-hidden="true" />
      <h2 className="text-sm font-semibold text-slate-900">{heading}</h2>
      <p className="text-sm text-slate-500">{body}</p>
    </div>
  );
}

interface SkeletonFormProps {
  fields?: number;
}

export function SkeletonForm({ fields = 8 }: SkeletonFormProps) {
  return (
    <div className="flex max-w-xl flex-col gap-6" aria-hidden="true">
      {Array.from({ length: fields }).map((_, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
      <Skeleton className="h-10 w-48" />
    </div>
  );
}
