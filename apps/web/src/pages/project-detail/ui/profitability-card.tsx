import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ProjectProfitabilityDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { useProjectProfitability } from "@/entities/profitability/api";
import { formatEur, formatHoursFromMinutes, formatPct, isForbidden } from "@/entities/profitability/model";

// Carte rentabilité compacte de la fiche projet (PROFIT-01, D-10, 04-UI-SPEC Surface 6).
// 403 (member) : rend `null` — ni titre ni espace (T-04-38) ; la requête ne retente pas sur 403.
// Coût partiel (D-06) : coût réel et marges `—` + bandeau amber. « Valeur du temps » n'est jamais un coût (D-03).

const SECTION_CLASS = "mb-6";

interface ProfitabilityCardProps {
  projectId: string;
}

export function ProfitabilityCard({ projectId }: ProfitabilityCardProps) {
  const { t } = useTranslation();
  const { data, isPending, isError, error, refetch } = useProjectProfitability(projectId);

  if (isError && isForbidden(error)) return null;

  if (isPending) {
    return (
      <section className={SECTION_CLASS}>
        <Skeleton className="h-24 w-full rounded-lg" />
      </section>
    );
  }

  if (isError) {
    return (
      <section className={`${SECTION_CLASS} flex items-center gap-2`}>
        <p className="text-sm text-red-600">{t("projects:detail.profitability.load_error")}</p>
        <Button variant="ghost" size="sm" onClick={() => refetch()}>
          {t("common:actions.retry")}
        </Button>
      </section>
    );
  }

  return (
    <section className={SECTION_CLASS}>
      <h2 className="mb-2 text-sm font-semibold text-slate-900">{t("projects:detail.profitability.title")}</h2>
      <ProfitabilityBody project={data} />
    </section>
  );
}

function ProfitabilityBody({ project }: { project: ProjectProfitabilityDto }) {
  const { t } = useTranslation();
  const isPartialCost = project.uncostedMinutes > 0;
  const cost = isPartialCost ? null : project.cost;
  const marginRealized = isPartialCost ? null : project.marginRealized;
  const marginPlanned = isPartialCost ? null : project.marginPlanned;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Kpi label={t("projects:detail.profitability.budgeted")} value={formatEur(project.budgeted)} />
        <Kpi label={t("projects:detail.profitability.cost")} value={formatEur(cost)} />
        <Kpi label={t("projects:detail.profitability.invoiced")} value={formatEur(project.invoiced)} />
        <Kpi
          label={t("projects:detail.profitability.margin_realized")}
          value={formatEur(marginRealized)}
          valueClass={marginClass(marginRealized)}
          subLine={marginRealized === null ? undefined : formatPct(project.marginRealizedPct)}
        />
      </div>

      <div className="mt-4 flex flex-wrap gap-x-4 text-xs text-slate-500">
        <span>
          {marginPlanned === null
            ? t("projects:detail.profitability.margin_planned", { amount: formatEur(marginPlanned) })
            : t("projects:detail.profitability.margin_planned_pct", {
                amount: formatEur(marginPlanned),
                pct: formatPct(project.marginPlannedPct),
              })}
        </span>
        <span>{t("projects:detail.profitability.time_value", { amount: formatEur(project.timeValue) })}</span>
      </div>

      {isPartialCost && (
        <p className="mt-4 rounded-md bg-amber-50 px-4 py-2 text-xs text-amber-700">
          {t("projects:detail.profitability.partial_cost", { hours: formatHoursFromMinutes(project.uncostedMinutes) })}{" "}
          <Link to="/profitability?tab=team" className="font-semibold underline">
            {t("projects:detail.profitability.fill_costs")}
          </Link>
        </p>
      )}
    </div>
  );
}

interface KpiProps {
  label: string;
  value: string;
  valueClass?: string;
  subLine?: string;
}

function Kpi({ label, value, valueClass = "text-slate-900", subLine }: KpiProps) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      <span className={`text-xl font-semibold tabular-nums ${valueClass}`}>{value}</span>
      {subLine && <span className={`text-xs ${valueClass}`}>{subLine}</span>}
    </div>
  );
}

// Signe décidé sur la chaîne (« - » en tête) ; indisponible => neutre.
function marginClass(amount: string | null): string {
  if (amount === null) return "text-slate-400";
  return amount.startsWith("-") ? "text-red-600" : "text-green-700";
}
