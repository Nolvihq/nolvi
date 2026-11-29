import { useState } from "react";
import { useParams } from "react-router-dom";
import { Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { useClientOrgOverview } from "@/entities/client-org/api";
import { ClientOrgEditDialog } from "@/features/client-org-edit/ui/client-org-edit-dialog";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { EM_DASH, formatEur } from "@/shared/lib/format";
import { computeLegalChecklist } from "@kessel/shared";
import type {
  ClientOrgDto,
  OverviewDealDto,
  OverviewProposalDto,
  OverviewProjectDto,
} from "@kessel/shared";

// Vue 360 d'une organisation cliente (/organisations/:id). CRM-07.
// 3 sections agrégées (Deals / Propositions / Projets) en lecture seule.
// Données via useClientOrgOverview(id) — scopé orgId serveur (T-6-19).

export function OrganisationDetailPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const { data: overview, isPending, isError } = useClientOrgOverview(id ?? "");
  const { isViewer } = useActiveRole();
  const [isEditOpen, setIsEditOpen] = useState(false);

  if (isPending) {
    return <LoadingState />;
  }

  if (isError || !overview) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-sm font-semibold text-red-600">{t("organisations:detail.load_error")}</p>
        <p className="text-sm text-slate-500">{t("organisations:detail.load_error_hint")}</p>
      </div>
    );
  }

  const { clientOrg, contactCount, dealCount, deals, proposals, projects } = overview;

  return (
    <div>
      <header className="mb-8 flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">{clientOrg.name}</h1>
            {clientOrg.isPublicEntity && <Badge className="bg-slate-100 text-slate-700">{t("organisations:detail.public_entity")}</Badge>}
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {t("organisations:detail.contacts", { count: contactCount })} · {t("organisations:detail.deals", { count: dealCount })}
          </p>
        </div>
        {!isViewer && (
          <Button variant="outline" size="sm" onClick={() => setIsEditOpen(true)}>
            <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
            {t("organisations:detail.edit")}
          </Button>
        )}
      </header>

      <LegalInfoCard clientOrg={clientOrg} />
      <ClientOrgEditDialog
        open={isEditOpen}
        onOpenChange={setIsEditOpen}
        clientOrg={clientOrg}
      />

      {/* Section Deals associés */}
      <section>
        <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">{t("organisations:detail.section_deals")}</h2>
        <TableContainer>
          {deals.length === 0 ? (
            <EmptySectionState />
          ) : (
            <DealsTable deals={deals} />
          )}
        </TableContainer>
      </section>

      {/* Section Propositions */}
      <section>
        <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">{t("organisations:detail.section_proposals")}</h2>
        <TableContainer>
          {proposals.length === 0 ? (
            <EmptySectionState />
          ) : (
            <ProposalsTable proposals={proposals} />
          )}
        </TableContainer>
      </section>

      {/* Section Projets */}
      <section>
        <h2 className="mb-3 mt-6 text-sm font-semibold text-slate-700">{t("organisations:detail.section_projects")}</h2>
        <TableContainer>
          {projects.length === 0 ? (
            <EmptySectionState />
          ) : (
            <ProjectsTable projects={projects} />
          )}
        </TableContainer>
      </section>
    </div>
  );
}

function LegalValue({ value }: { value: string | null | undefined }) {
  const text = value?.trim();
  return text ? <span>{text}</span> : <span className="text-slate-400">{EM_DASH}</span>;
}

// Bloc lecture identité légale. Badge « Incomplet » si une donnée acheteur requise à
// l'émission manque (le vendeur est ignoré ici : `scope === "buyer"` uniquement).
export function LegalInfoCard({ clientOrg }: { clientOrg: ClientOrgDto }) {
  const { t } = useTranslation();
  const isIncomplete = computeLegalChecklist(null, clientOrg).some((m) => m.scope === "buyer");
  const cityLine = [clientOrg.postalCode?.trim(), clientOrg.city?.trim()].filter(Boolean).join(" ");

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold text-slate-900">{t("organisations:detail.legal.title")}</h2>
        {isIncomplete && (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
            {t("organisations:detail.legal.incomplete")}
          </span>
        )}
      </div>
      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-slate-500">{t("organisations:detail.legal.siren")}</dt>
          <dd className="mt-0.5 text-slate-900">
            <LegalValue value={clientOrg.siren} />
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">{t("organisations:detail.legal.address")}</dt>
          <dd className="mt-0.5 text-slate-900">
            {clientOrg.street?.trim() || cityLine ? (
              <>
                {clientOrg.street?.trim() && <div>{clientOrg.street.trim()}</div>}
                {cityLine && <div>{cityLine}</div>}
              </>
            ) : (
              <LegalValue value={null} />
            )}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">{t("organisations:detail.legal.country")}</dt>
          <dd className="mt-0.5 text-slate-900">
            <LegalValue value={clientOrg.country} />
          </dd>
        </div>
        {clientOrg.isPublicEntity && clientOrg.serviceCode?.trim() && (
          <div className="min-w-0">
            <dt className="text-xs text-slate-500">{t("organisations:detail.legal.service_code")}</dt>
            <dd className="mt-0.5 font-mono text-xs break-all text-slate-900">{clientOrg.serviceCode.trim()}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function DealsTable({ deals }: { deals: OverviewDealDto[] }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("organisations:detail.col_title")}</TableHead>
          <TableHead>{t("organisations:detail.col_status")}</TableHead>
          <TableHead className="text-right">{t("organisations:detail.col_amount")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {deals.map((deal) => (
          <TableRow key={deal.id} className="h-10">
            <TableCell className="font-medium">{deal.title}</TableCell>
            <TableCell className="text-slate-500">{deal.status}</TableCell>
            <TableCell className="text-right tabular-nums">{formatEur(deal.amount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ProposalsTable({ proposals }: { proposals: OverviewProposalDto[] }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("organisations:detail.col_title")}</TableHead>
          <TableHead>{t("organisations:detail.col_status")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {proposals.map((p) => (
          <TableRow key={p.id} className="h-10">
            <TableCell className="font-medium">{p.title}</TableCell>
            <TableCell className="text-slate-500">{p.status}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ProjectsTable({ projects }: { projects: OverviewProjectDto[] }) {
  const { t } = useTranslation();
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("organisations:detail.col_title")}</TableHead>
          <TableHead>{t("organisations:detail.col_status")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {projects.map((p) => (
          <TableRow key={p.id} className="h-10">
            <TableCell className="font-medium">{p.title}</TableCell>
            <TableCell className="text-slate-500">{p.status}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function EmptySectionState() {
  const { t } = useTranslation();
  return <p className="py-4 text-center text-sm text-slate-400">{t("organisations:detail.empty_section")}</p>;
}

function LoadingState() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-32" />
      </div>
      {[1, 2, 3].map((i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ))}
    </div>
  );
}
