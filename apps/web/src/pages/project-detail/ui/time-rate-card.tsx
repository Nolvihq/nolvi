import { AlertTriangle } from "lucide-react";
import type { ProjectTimeAggregateDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatEur } from "@/shared/lib/format-eur";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useProjectTimeAggregate } from "@/entities/project/api";
import { isHourlyRateUndefined, type Project } from "@/entities/project/model";
import { formatHoursFromMinutes } from "@/entities/profitability/model";
import { HourlyRateField } from "@/features/update-project-hourly-rate/ui/hourly-rate-field";

// Carte « Temps et taux horaire » de la fiche projet (D-01..D-05, D-18, TIME-06 ; 07-UI-SPEC Surface 1).
// Visible de tous les rôles : l'owner édite le taux, les autres le lisent. Rôle non confirmé = lecture
// seule (fail-closed, T-07-45). Aucun montant n'est recalculé ici : l'agrégat vient de l'API.

const UNDEFINED_RATE_LABEL = "Non défini";
const READ_ONLY_HELP = "Modifiable par le propriétaire de l'organisation.";
const WARNING_TITLE = "Taux horaire non défini";
const WARNING_BODY_BASE = "Les saisies de ce projet sont valorisées à 0 € tant qu'aucun taux n'est renseigné.";
const WARNING_BODY_OWNER = `${WARNING_BODY_BASE} Renseignez-le ci-dessus : les saisies non facturées à 0 € seront mises à jour.`;
const WARNING_BODY_MEMBER = `${WARNING_BODY_BASE} Le propriétaire de l'organisation peut le définir.`;
const AGGREGATE_ERROR = "Impossible de charger le temps du projet.";
const AGGREGATE_EMPTY = "Aucune saisie de temps sur ce projet.";
const AGGREGATE_NOTE = "Hors saisies rejetées. Valeur calculée au taux de chaque saisie.";

interface TimeRateCardProps {
  project: Project;
}

export function TimeRateCard({ project }: TimeRateCardProps) {
  const { isOwner, isLoading } = useIsOwner();
  const canEdit = isOwner && !isLoading;
  const rateUndefined = isHourlyRateUndefined(project.hourlyRate);

  return (
    <section className="mb-6">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-900">Temps et taux horaire</h2>

        {canEdit ? <HourlyRateField project={project} /> : <ReadOnlyRate rate={project.hourlyRate} />}

        {rateUndefined && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-700"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <span className="font-semibold">{WARNING_TITLE}</span>{" "}
              {canEdit ? WARNING_BODY_OWNER : WARNING_BODY_MEMBER}
            </p>
          </div>
        )}

        <TimeAggregate projectId={project.id} />
      </div>
    </section>
  );
}

function ReadOnlyRate({ rate }: { rate: string }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm text-slate-900">Taux horaire</span>
      {isHourlyRateUndefined(rate) ? (
        <span className="text-sm text-slate-400">{UNDEFINED_RATE_LABEL}</span>
      ) : (
        <span className="text-sm tabular-nums text-slate-900">{formatEur(rate)} / h</span>
      )}
      <p className="text-xs text-slate-500">{READ_ONLY_HELP}</p>
    </div>
  );
}

function TimeAggregate({ projectId }: { projectId: string }) {
  const { data, isPending, isError, refetch } = useProjectTimeAggregate(projectId);

  if (isPending) return <Skeleton className="mt-4 h-24 w-full rounded-lg" />;

  if (isError) {
    return (
      <div className="mt-4 flex items-center gap-2">
        <p className="text-sm text-red-600">{AGGREGATE_ERROR}</p>
        <Button variant="ghost" size="sm" onClick={() => refetch()}>
          Réessayer
        </Button>
      </div>
    );
  }

  const aggregate = data[0];
  if (!aggregate) return <p className="mt-4 text-sm text-slate-500">{AGGREGATE_EMPTY}</p>;

  return <AggregateKpis aggregate={aggregate} />;
}

function AggregateKpis({ aggregate }: { aggregate: ProjectTimeAggregateDto }) {
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Kpi label="Heures facturables" value={formatHoursFromMinutes(aggregate.billableMinutes)} />
        <Kpi label="Valeur facturable" value={formatEur(aggregate.billableCost)} />
        <Kpi label="Heures non facturables" value={formatHoursFromMinutes(aggregate.nonBillableMinutes)} />
        <Kpi label="Valeur non facturable" value={formatEur(aggregate.nonBillableCost)} />
      </div>
      <p className="mt-4 text-xs text-slate-500">{AGGREGATE_NOTE}</p>
    </>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-slate-500">{label}</span>
      <span className="text-xl font-semibold tabular-nums text-slate-900">{value}</span>
    </div>
  );
}
