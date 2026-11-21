import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useOrgExports } from "@/entities/org-exports/api";
import { failedMonthlyBanner, withDe } from "@/entities/org-exports/model";

// U-10 : bandeau global « l'export mensuel a échoué », visible de l'owner seulement (UI-SPEC Surface 9).
// Non masquable : il disparaît quand la dernière période exportée n'est plus en échec (relance réussie).
// Information d'aide : rien pendant le chargement ni en erreur.

const BODY = "Aucun email n'a été envoyé. Relancez l'export depuis les réglages.";
const LINK_LABEL = "Relancer l'export";
const LINK_HREF = "/settings/data#export-mensuel";

function MonthlyExportFailedBannerContent() {
  const { data } = useOrgExports();
  const banner = data ? failedMonthlyBanner(data) : null;
  if (!banner) return null;

  return (
    <div role="status" className="mb-6 flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-red-700">
      <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">{`L'export mensuel des factures ${withDe(banner.periodLabel)} a échoué.`}</p>
        <p className="text-xs">{BODY}</p>
        <Link to={LINK_HREF} className="text-xs text-slate-900 underline underline-offset-2">
          {LINK_LABEL}
        </Link>
      </div>
    </div>
  );
}

// La requête n'est montée que pour l'owner (fail-closed) : les autres rôles reçoivent un 403 sur les exports.
export function MonthlyExportFailedBanner() {
  const { isOwner } = useActiveRole();
  if (!isOwner) return null;
  return <MonthlyExportFailedBannerContent />;
}
