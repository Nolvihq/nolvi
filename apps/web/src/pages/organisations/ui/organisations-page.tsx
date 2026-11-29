import { useState } from "react";
import { Building2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { ClientOrgDialog } from "@/features/create-client-org/ui/client-org-dialog";
import { useClientOrgs } from "@/entities/client-org/api";
import { formatDate } from "@/shared/lib/format";

// Page /organisations (couche `pages`). CRM-05 : liste des organisations clientes + création.
// Row click -> vue 360 /organisations/:id. Empty state Building2 + CTA.

const SKELETON_ROWS = 4;

export function OrganisationsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: orgs, isPending, isError, refetch } = useClientOrgs();
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div>
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900">{t("organisations:list.title")}</h1>
        <Button onClick={() => setDialogOpen(true)}>{t("organisations:list.new")}</Button>
      </header>

      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError onRetry={() => refetch()} />
        ) : orgs.length === 0 ? (
          <EmptyState onCreate={() => setDialogOpen(true)} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("organisations:list.col_name")}</TableHead>
                <TableHead>{t("organisations:list.col_created")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orgs.map((org) => (
                <TableRow
                  key={org.id}
                  className="h-11 cursor-pointer hover:bg-slate-50"
                  onClick={() => navigate(`/organisations/${org.id}`)}
                >
                  <TableCell className="font-medium">{org.name}</TableCell>
                  <TableCell className="text-slate-500">{formatDate(org.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      <ClientOrgDialog open={dialogOpen} onOpenChange={setDialogOpen} />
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
          <Skeleton className="h-4 w-32" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <Building2 className="h-10 w-10 text-slate-300" />
      <h2 className="text-base font-semibold text-slate-900">{t("organisations:list.empty_title")}</h2>
      <p className="max-w-sm text-sm text-slate-500">{t("organisations:list.empty_body")}</p>
      <Button onClick={onCreate} className="mt-1">
        {t("organisations:list.new")}
      </Button>
    </div>
  );
}
