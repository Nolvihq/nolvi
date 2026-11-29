import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { EINVOICING_DEADLINE, type EInvoicingReadinessDto } from "@kessel/shared";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatDateLong, formatNumber } from "@/shared/lib/format";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useEInvoicingReadiness } from "@/entities/einvoicing/readiness-api";
import { compactTodoItems, countdownView, daysUntilDeadline } from "@/entities/einvoicing/readiness-model";

// Carte « prêt pour le 1er septembre 2027 » de la page d'accueil (07-UI-SPEC S3, EINV-07, D-10, D-12).
// Réservée à l'owner : un autre rôle, ou un rôle encore en chargement, ne voit rien et ne déclenche aucune requête.
// Information d'aide : rien en cas d'erreur de chargement. Aucun bouton pour la masquer (A-05) : un avertissement
// de conformité ne se ferme pas d'un clic ; prête, la carte se réduit à une ligne.
// Le verdict et les lignes viennent de l'API, le web ne les recalcule pas (D-13).

const DETAIL_PATH = "/settings/einvoicing";
const LINK_CLASS = "text-xs text-slate-900 underline underline-offset-2 hover:no-underline";
// Cible tactile de 44 px pour le lien de bas de carte ; la ligne « prêt » garde un lien de texte (précédent first-run).
const FOOTER_LINK_CLASS = cn(LINK_CLASS, "inline-flex min-h-11 items-center");
const LINE_LINK_CLASS = cn(LINK_CLASS, "inline-flex min-h-6 items-center");
const PILL_AMBER = "bg-amber-100 text-amber-700";
const TITLE_ID = "einvoicing-readiness-home-title";

function CountdownLine({ now }: { now: Date }) {
  const { t } = useTranslation();
  const view = countdownView(daysUntilDeadline(now));
  const date = formatDateLong(EINVOICING_DEADLINE);
  if (view.kind === "today") {
    return <p className="text-xs font-semibold text-slate-900">{t("einvoicing:readiness.countdown.today", { date })}</p>;
  }
  if (view.kind === "passed") {
    return <p className="text-xs text-slate-600">{t("einvoicing:readiness.countdown.passed", { date })}</p>;
  }
  return (
    <p className="text-xs text-slate-500">
      <span className="text-sm font-semibold tabular-nums text-slate-900">{formatNumber(view.days)}</span>{" "}
      {t("einvoicing:readiness.countdown.value_unit", { count: view.days })}{" "}
      {t("einvoicing:readiness.countdown.until", { date })}
    </p>
  );
}

// `now` : instant de référence du décompte, injectable pour les specs (par défaut l'instant du rendu).
export function EInvoicingReadinessCardView({ dto, now = new Date() }: { dto: EInvoicingReadinessDto; now?: Date }) {
  const { t } = useTranslation();
  const date = formatDateLong(EINVOICING_DEADLINE);

  if (dto.overall === "ready") {
    return (
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />
        <span className="text-xs text-slate-500">{t("einvoicing:dashboard.ready_line", { date })}</span>
        <Link to={DETAIL_PATH} className={LINE_LINK_CLASS}>
          {t("einvoicing:dashboard.link")}
        </Link>
      </div>
    );
  }

  const items = compactTodoItems(dto);
  return (
    <section aria-labelledby={TITLE_ID} className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <h2 id={TITLE_ID} className="min-w-0 text-base font-semibold text-slate-900">
          {t("einvoicing:readiness.title", { date })}
        </h2>
        <Badge className={PILL_AMBER}>{t("einvoicing:readiness.overall.todo")}</Badge>
      </div>
      <div className="mt-1">
        <CountdownLine now={now} />
      </div>
      {items.length > 0 && (
        <ul role="list" className="mt-4 flex flex-col gap-2">
          {items.map((item) => (
            <li key={item.id} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <p className="min-w-0 break-words text-sm text-slate-900">
                {item.count === null ? t(item.textKey) : t(item.textKey, { count: item.count })}
              </p>
            </li>
          ))}
        </ul>
      )}
      <Link to={DETAIL_PATH} className={cn(FOOTER_LINK_CLASS, "mt-2")}>
        {t("einvoicing:dashboard.link")}
      </Link>
    </section>
  );
}

export function EInvoicingReadinessCard() {
  const { isOwner, isLoading } = useIsOwner();
  // Désactivée pour un non-owner et pendant le chargement du rôle : aucune requête ne part (D-12, T-07-53).
  const { data, isPending, isError } = useEInvoicingReadiness(isOwner);
  if (isLoading || !isOwner) return null;
  if (isError) return null;
  if (isPending || data === undefined) return <Skeleton className="mb-6 h-24 w-full" />;
  return <EInvoicingReadinessCardView dto={data} />;
}
