import { Link } from "react-router-dom";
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
        <p className="text-sm text-red-600">Impossible de charger la rentabilité.</p>
        <Button variant="ghost" size="sm" onClick={() => refetch()}>
          Réessayer
        </Button>
      </section>
    );
  }

  return (
    <section className={SECTION_CLASS}>
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Rentabilité</h2>
      <ProfitabilityBody project={data} />
    </section>
  );
}

function ProfitabilityBody({ project }: { project: ProjectProfitabilityDto }) {
  const isPartialCost = project.uncostedMinutes > 0;
  const cost = isPartialCost ? null : project.cost;
  const marginRealized = isPartialCost ? null : project.marginRealized;
  const marginPlanned = isPartialCost ? null : project.marginPlanned;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Kpi label="Budget signé HT" value={formatEur(project.budgeted)} />
        <Kpi label="Coût réel" value={formatEur(cost)} />
        <Kpi label="Facturé HT" value={formatEur(project.invoiced)} />
        <Kpi
          label="Marge réalisée"
          value={formatEur(marginRealized)}
          valueClass={marginClass(marginRealized)}
          subLine={marginRealized === null ? undefined : formatPct(project.marginRealizedPct)}
        />
      </div>

      <div className="mt-4 flex flex-wrap gap-x-4 text-xs text-slate-500">
        <span>
          Marge prévue : {formatEur(marginPlanned)}
          {marginPlanned !== null && ` (${formatPct(project.marginPlannedPct)})`}
        </span>
        <span>Valeur du temps au taux facturé : {formatEur(project.timeValue)} (hors coût interne)</span>
      </div>

      {isPartialCost && (
        <p className="mt-4 rounded-md bg-amber-50 px-4 py-2 text-xs text-amber-700">
          {formatHoursFromMinutes(project.uncostedMinutes)} sans coût interne : marge indisponible.{" "}
          <Link to="/profitability?tab=team" className="font-semibold underline">
            Renseigner les coûts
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
