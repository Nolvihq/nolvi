import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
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

interface TimeRateCardProps {
  project: Project;
}

export function TimeRateCard({ project }: TimeRateCardProps) {
  const { t } = useTranslation();
  const { isOwner, isLoading } = useIsOwner();
  const canEdit = isOwner && !isLoading;
  const rateUndefined = isHourlyRateUndefined(project.hourlyRate);

  return (
    <section className="mb-6">
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-900">{t("projects:detail.time_rate.title")}</h2>

        {canEdit ? <HourlyRateField project={project} /> : <ReadOnlyRate rate={project.hourlyRate} />}

        {rateUndefined && (
          <div
            role="status"
            className="mt-4 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-700"
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <span className="font-semibold">{t("projects:detail.time_rate.warning_title")}</span>{" "}
              {canEdit
                ? t("projects:detail.time_rate.warning_body_owner")
                : t("projects:detail.time_rate.warning_body_member")}
            </p>
          </div>
        )}

        <TimeAggregate projectId={project.id} />
      </div>
    </section>
  );
}

function ReadOnlyRate({ rate }: { rate: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm text-slate-900">{t("projects:detail.time_rate.rate_label")}</span>
      {isHourlyRateUndefined(rate) ? (
        <span className="text-sm text-slate-400">{t("projects:detail.time_rate.undefined")}</span>
      ) : (
        <span className="text-sm tabular-nums text-slate-900">{t("projects:detail.time_rate.per_hour", { amount: formatEur(rate) })}</span>
      )}
      <p className="text-xs text-slate-500">{t("projects:detail.time_rate.read_only_help")}</p>
    </div>
  );
}

function TimeAggregate({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const { data, isPending, isError, refetch } = useProjectTimeAggregate(projectId);

  if (isPending) return <Skeleton className="mt-4 h-24 w-full rounded-lg" />;

  if (isError) {
    return (
      <div className="mt-4 flex items-center gap-2">
        <p className="text-sm text-red-600">{t("projects:detail.time_rate.aggregate_error")}</p>
        <Button variant="ghost" size="sm" onClick={() => refetch()}>
          {t("common:actions.retry")}
        </Button>
      </div>
    );
  }

  const aggregate = data[0];
  if (!aggregate) return <p className="mt-4 text-sm text-slate-500">{t("projects:detail.time_rate.aggregate_empty")}</p>;

  return <AggregateKpis aggregate={aggregate} />;
}

function AggregateKpis({ aggregate }: { aggregate: ProjectTimeAggregateDto }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
        <Kpi label={t("projects:detail.time_rate.billable_hours")} value={formatHoursFromMinutes(aggregate.billableMinutes)} />
        <Kpi label={t("projects:detail.time_rate.billable_value")} value={formatEur(aggregate.billableCost)} />
        <Kpi label={t("projects:detail.time_rate.non_billable_hours")} value={formatHoursFromMinutes(aggregate.nonBillableMinutes)} />
        <Kpi label={t("projects:detail.time_rate.non_billable_value")} value={formatEur(aggregate.nonBillableCost)} />
      </div>
      <p className="mt-4 text-xs text-slate-500">{t("projects:detail.time_rate.aggregate_note")}</p>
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
