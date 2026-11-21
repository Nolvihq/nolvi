import { ShieldCheck } from "lucide-react";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useOrgExports } from "@/entities/org-exports/api";
import { RgpdExportCard } from "./rgpd-export-card";

// SettingsDataPage — page /settings/data « Données & RGPD » (04-UI-SPEC Surface 7, RGPD-01, RGPD-04, U-08).
// Réservée à l'owner : un autre rôle voit ForbiddenCard, sans requête ni contrôle (le serveur refuse en 403).

function DataBody() {
  const { data, isPending, isError, refetch } = useOrgExports();

  if (isPending) return <SkeletonForm fields={3} />;
  if (isError) return <PageError onRetry={() => void refetch()} heading="Impossible de charger les exports." />;

  return (
    <div className="flex flex-col gap-6">
      <RgpdExportCard list={data} />
    </div>
  );
}

export function SettingsDataPage() {
  const { isOwner, isLoading } = useIsOwner();

  function renderBody() {
    if (isLoading) return <SkeletonForm fields={3} />;
    if (!isOwner) return <ForbiddenCard icon={ShieldCheck} />;
    return <DataBody />;
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">Données &amp; RGPD</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">
          Exportez vos données, programmez l'export de vos factures ou supprimez votre organisation.
        </p>
      </header>
      {renderBody()}
    </div>
  );
}
