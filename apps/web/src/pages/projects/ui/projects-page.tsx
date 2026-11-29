import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { FolderOpen } from "lucide-react";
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
import { EM_DASH, formatDate, formatNumber } from "@/shared/lib/format";
import { useProjects } from "@/entities/project/api";
import { PROJECT_STATUS_META } from "@/entities/project/status";

// Page Projets (couche `pages`). Couvre SC4 : liste /projects (titre, statut badge, budget).
// Pattern identique à deals-page : header h1, TableContainer, 4 états (loading/error/empty/data).
// Pas de filtre ni de CTA "Nouveau projet" — les projets sont créés automatiquement à la signature.
// Clic sur ligne → /projects/:id (navigate, pas de dialog).

const SKELETON_ROWS = 5;

// Montant et date passent par shared/lib/format : les formateurs sont construits à l'appel dans la langue active.
function formatBudget(total: string, currency: string): string {
  const n = Number(total);
  if (Number.isNaN(n)) return EM_DASH;
  return formatNumber(n, { style: "currency", currency, maximumFractionDigits: 2 });
}

export function ProjectsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: projects, isPending, isError, refetch } = useProjects();

  return (
    <div>
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("projects:list.title")}</h1>
      </header>

      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} heading={t("projects:list.load_error")} />
        ) : projects.length === 0 ? (
          <EmptyState />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("projects:list.col_title")}</TableHead>
                <TableHead>{t("projects:list.col_status")}</TableHead>
                <TableHead className="text-right">{t("projects:list.col_budget")}</TableHead>
                <TableHead>{t("projects:list.col_deal")}</TableHead>
                <TableHead>{t("projects:list.col_date")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((project) => {
                const meta = PROJECT_STATUS_META[project.status];
                return (
                  <TableRow
                    key={project.id}
                    className="h-11 cursor-pointer hover:bg-slate-50"
                    onClick={() => navigate(`/projects/${project.id}`)}
                  >
                    <TableCell className="font-medium">{project.title}</TableCell>
                    <TableCell>
                      <Badge className={meta.badge}>{meta.label}</Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatBudget(
                        project.budgetSnapshot.total,
                        project.budgetSnapshot.currency,
                      )}
                    </TableCell>
                    <TableCell className="text-slate-500">
                      {project.dealId ?? EM_DASH}
                    </TableCell>
                    <TableCell className="text-slate-500">
                      {formatDate(project.createdAt)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </TableContainer>
    </div>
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
          <Skeleton className="h-4 w-32" />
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
      <h2 className="text-base font-semibold text-slate-900">{t("projects:list.empty_title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("projects:list.empty_body")}</p>
    </div>
  );
}
