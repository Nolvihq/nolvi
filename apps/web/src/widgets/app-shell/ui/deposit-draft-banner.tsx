import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { useInvoices } from "@/entities/invoice/api";
import { depositDraftBanner } from "@/entities/invoice/model";

// D-04 : bandeau global « acompte à émettre », visible de l'owner seulement (UI-SPEC Surface 1).
// Persistant tant qu'un brouillon d'acompte reste à émettre : couvre les instances sans SMTP.
// Information d'aide : rien pendant le chargement ou en erreur.

function DepositDraftBannerContent() {
  const { data } = useInvoices();
  const banner = data ? depositDraftBanner(data) : null;
  if (!banner) return null;

  return (
    <div role="status" className="mb-6 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-700">
      <AlertTriangle className="mt-1 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">{banner.title}</p>
        <p className="text-xs">{banner.body}</p>
        <Link to={banner.href} className="text-xs text-slate-900 underline underline-offset-2">
          {banner.linkLabel}
        </Link>
      </div>
    </div>
  );
}

// La requête n'est montée que pour l'owner : les autres rôles n'émettent pas et ne reçoivent rien.
export function DepositDraftBanner() {
  const { isOwner } = useActiveRole();
  if (!isOwner) return null;
  return <DepositDraftBannerContent />;
}
