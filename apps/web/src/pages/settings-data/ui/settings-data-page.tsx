import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { ForbiddenCard, PageError, SkeletonForm } from "@/shared/ui/page-states";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useOrgExports } from "@/entities/org-exports/api";
import { scrollAnchorOf } from "../scroll-anchor";
import { DeleteOrgCard } from "./delete-org-card";
import { MonthlyExportCard } from "./monthly-export-card";
import { RgpdExportCard } from "./rgpd-export-card";

// SettingsDataPage — page /settings/data « Données & RGPD » (04-UI-SPEC Surface 7, RGPD-01, RGPD-04, U-08).
// Réservée à l'owner : un autre rôle voit ForbiddenCard, sans requête ni contrôle (le serveur refuse en 403).

function DataBody() {
  const { t } = useTranslation();
  const { data, isPending, isError, refetch } = useOrgExports();
  const { hash } = useLocation();
  const isReady = data !== undefined;

  // Le lien du bandeau d'échec vise #export-mensuel : la carte n'existe qu'après le chargement, et le routeur
  // ne fait pas défiler seul vers une ancre. Seules les ancres de la liste blanche font défiler.
  useEffect(() => {
    const anchor = scrollAnchorOf(hash);
    if (isReady && anchor) document.getElementById(anchor)?.scrollIntoView();
  }, [isReady, hash]);

  if (isPending) return <SkeletonForm fields={3} />;
  if (isError) return <PageError onRetry={() => void refetch()} heading={t("settings-data:page.load_error")} />;

  return (
    <div className="flex flex-col gap-6">
      <RgpdExportCard list={data} />
      <MonthlyExportCard list={data} />
      <DeleteOrgCard list={data} />
    </div>
  );
}

export function SettingsDataPage() {
  const { t } = useTranslation();
  const { isOwner, isLoading } = useIsOwner();

  function renderBody() {
    if (isLoading) return <SkeletonForm fields={3} />;
    if (!isOwner) return <ForbiddenCard icon={ShieldCheck} />;
    return <DataBody />;
  }

  return (
    <div>
      <header className="mb-8">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("settings-data:page.title")}</h1>
        <p className="mt-1 max-w-xl text-sm text-slate-500">
          {t("settings-data:page.intro")}
        </p>
      </header>
      {renderBody()}
    </div>
  );
}
