import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";

// État « Réservé au propriétaire » (04-UI-SPEC Surface 1) : remplace tout le contenu sous le h1 quand
// une requête de la page renvoie 403. Le serveur est l'autorité (D-14) ; le NavItem reste visible.

export { isForbidden } from "@/entities/profitability/model";

export function OwnerOnlyState() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <Lock className="h-10 w-10 text-slate-300" />
      <h2 className="text-sm font-semibold text-slate-900">{t("profitability:owner_only.title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("profitability:owner_only.body")}</p>
    </div>
  );
}
