import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate } from "react-router-dom";
import { FolderOpen } from "lucide-react";
import type { ProjectProfitabilityDto, ProjectStatus } from "@kessel/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { PROJECT_STATUS_META } from "@/entities/project/status";
import { useProjectsProfitability } from "@/entities/profitability/api";
import {
  EM_DASH,
  formatEur,
  formatHoursFromMinutes,
  formatPct,
} from "@/entities/profitability/model";
import { isForbidden } from "./owner-only-state";

// Onglet Projets (PROFIT-01, 04-UI-SPEC Surface 3). Cumul depuis le début de chaque projet : pas de
// fenêtre. Coût partiel (D-06) : le coût et les marges affichent « — » + heures sans coût interne,
// jamais un coût partiel présenté comme un coût. Pas de ligne de total (aucune somme côté UI).

const SKELETON_ROWS = 5;
const LINK_FOCUS_CLASS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400";

interface ProjectsTabProps {
  onForbidden: () => void;
}

export function ProjectsTab({ onForbidden }: ProjectsTabProps) {
  const { t } = useTranslation();
  const { data, isPending, isError, error, refetch } = useProjectsProfitability();

  useEffect(() => {
    if (isForbidden(error)) onForbidden();
  }, [error, onForbidden]);

  if (isError && isForbidden(error)) return null;

  return (
    <div>
      <p className="mb-4 text-xs text-slate-500">{t("profitability:projects.note")}</p>
      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError
            onRetry={() => refetch()}
            heading={t("profitability:projects.load_error")}
          />
        ) : data.length === 0 ? (
          <EmptyState />
        ) : (
          <ProjectsTable projects={data} />
        )}
      </TableContainer>
    </div>
  );
}

function ProjectsTable({ projects }: { projects: ProjectProfitabilityDto[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("profitability:projects.col_project")}</TableHead>
          <TableHead>{t("profitability:projects.col_status")}</TableHead>
          <TableHead className="text-right">{t("profitability:projects.col_budgeted")}</TableHead>
          <TableHead className="text-right">{t("profitability:projects.col_cost")}</TableHead>
          <TableHead className="text-right">{t("profitability:projects.col_invoiced")}</TableHead>
          <TableHead className="text-right">{t("profitability:projects.col_margin_planned")}</TableHead>
          <TableHead className="text-right">{t("profitability:projects.col_margin_realized")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {projects.map((project) => {
          const meta = PROJECT_STATUS_META[project.status as ProjectStatus];
          // D-06 : au moins une saisie sans coût interne => coût et marges indisponibles.
          const isPartialCost = project.uncostedMinutes > 0;
          return (
            <TableRow
              key={project.projectId}
              className="h-11 cursor-pointer hover:bg-slate-50"
              onClick={() => navigate(`/projects/${project.projectId}`)}
            >
              <TableCell>
                <Link
                  to={`/projects/${project.projectId}`}
                  onClick={(event) => event.stopPropagation()}
                  className={`rounded-sm text-sm font-semibold text-slate-900 ${LINK_FOCUS_CLASS}`}
                >
                  {project.title}
                </Link>
              </TableCell>
              <TableCell>
                {meta ? <Badge className={meta.badge}>{meta.label}</Badge> : EM_DASH}
              </TableCell>
              <TableCell className="text-right tabular-nums">
                <MoneyOrDash amount={project.budgeted} />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {isPartialCost ? <Dash /> : <MoneyOrDash amount={project.cost} />}
                {isPartialCost ? (
                  <p className="text-xs text-amber-700">
                    {t("profitability:projects.uncosted", { hours: formatHoursFromMinutes(project.uncostedMinutes) })}
                  </p>
                ) : project.minutes === 0 ? (
                  <p className="text-xs text-slate-500">{t("profitability:projects.no_time")}</p>
                ) : null}
              </TableCell>
              <TableCell className="text-right tabular-nums">{formatEur(project.invoiced)}</TableCell>
              <TableCell className="text-right tabular-nums">
                <MarginCell
                  amount={isPartialCost ? null : project.marginPlanned}
                  pct={project.marginPlannedPct}
                />
              </TableCell>
              <TableCell className="text-right tabular-nums">
                <MarginCell
                  amount={isPartialCost ? null : project.marginRealized}
                  pct={project.marginRealizedPct}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function Dash() {
  return <span className="text-slate-400">{EM_DASH}</span>;
}

function MoneyOrDash({ amount }: { amount: string | null }) {
  return amount === null ? <Dash /> : <>{formatEur(amount)}</>;
}

// Signe décidé sur la chaîne (« - » en tête), pas via Number : « -0,00 » ne doit pas virer au vert par arrondi.
function MarginCell({ amount, pct }: { amount: string | null; pct: string | null }) {
  if (amount === null) return <Dash />;
  const colorClass = amount.startsWith("-") ? "text-red-600" : "text-green-700";
  return (
    <>
      <span className={`font-semibold ${colorClass}`}>{formatEur(amount)}</span>
      {pct === null ? (
        <p className="text-xs text-slate-400">{EM_DASH}</p>
      ) : (
        <p className={`text-xs ${colorClass}`}>{formatPct(pct)}</p>
      )}
    </>
  );
}

function LoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div
          key={i}
          className="flex h-11 items-center gap-4 border-b border-slate-100 px-4 last:border-0"
        >
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="ml-auto h-4 w-24" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-24" />
        </div>
      ))}
    </div>
  );
}

function EmptyState() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <FolderOpen className="h-10 w-10 text-slate-300" />
      <h2 className="text-sm font-semibold text-slate-900">{t("profitability:projects.empty_title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("profitability:projects.empty_body")}</p>
    </div>
  );
}
