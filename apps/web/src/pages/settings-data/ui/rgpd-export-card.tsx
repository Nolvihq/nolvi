import { useState } from "react";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { formatDateParis } from "@/entities/invoice/model";
import { useRequestExport } from "@/entities/org-exports/api";
import {
  REQUEST_EXPORT_ERROR,
  completionAnnouncement,
  exportStatusView,
  formatFileSize,
  isExportInProgressError,
} from "@/entities/org-exports/model";
import { ExportDownloadLink, ExportIssue, ExportStatusBadge } from "./export-row-parts";

// Carte 1 : export RGPD à la demande (RGPD-01, U-09, U-27, T-04-83).
// Un seul export en préparation à la fois ; l'achèvement est annoncé sans temps réel (rafraîchissement de la liste).
// Téléchargement : lien vers GET /api/orgs/me/exports/:id/download (route authentifiée par cookie, aucune URL
// présignée), rendu par ExportDownloadLink seulement si le statut est Prêt et non expiré.

const TITLE = "Export de vos données";
const BODY =
  "Une archive ZIP avec toutes les données de votre organisation au format JSON, et vos documents : factures et avoirs en PDF et Factur-X, propositions en PDF, fichiers du portail.";
const EMAIL_HELP = "Un lien de téléchargement vous est aussi envoyé par email. Il faut être connecté pour télécharger.";
const EMPTY_STATE = "Aucun export demandé.";
const EMPTY_STATE_BODY = "Demandez un export pour obtenir une archive de vos données et de vos documents.";
const REQUEST_LABEL = "Demander un export";
const PENDING_LABEL = "Export en préparation…";

function ExportRow({ dto }: { dto: OrgExportDto }) {
  const view = exportStatusView(dto, "rgpd");
  const size = formatFileSize(dto.sizeBytes);
  const requestedOn = formatDateParis(dto.createdAt);
  const availableUntil = view.canDownload && dto.expiresAt ? formatDateParis(dto.expiresAt) : null;

  return (
    <li className="flex flex-col gap-1 border-t border-slate-200 py-3 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm text-slate-900">Demandé le {requestedOn}</span>
        <ExportStatusBadge view={view} />
        {size && <span className="text-sm text-slate-500">{size}</span>}
        {availableUntil && <span className="text-sm text-slate-500">Disponible jusqu'au {availableUntil}</span>}
        {view.canDownload && (
          <span className="sm:ml-auto">
            <ExportDownloadLink id={dto.id} label={`Télécharger l'export demandé le ${requestedOn}`} />
          </span>
        )}
      </div>
      <ExportIssue view={view} />
    </li>
  );
}

export function RgpdExportCard({ list }: { list: OrgExportListDto }) {
  const { mutate: requestExport, isPending } = useRequestExport();
  const [announcement, setAnnouncement] = useState("");
  const [seen, setSeen] = useState<readonly OrgExportDto[]>(list.rgpd);

  // Ajustement d'état pendant le rendu : la liste change quand un export en cours se termine.
  if (seen !== list.rgpd) {
    setSeen(list.rgpd);
    const message = completionAnnouncement(seen, list.rgpd);
    if (message) setAnnouncement(message);
  }

  const inProgress = isPending || list.rgpd.some((dto) => dto.status === "PENDING" || dto.status === "RUNNING");

  function handleRequest() {
    setAnnouncement("");
    requestExport(undefined, {
      onError: (error) => {
        // 409 EXPORT_IN_PROGRESS : même état que « en préparation », la liste est relue par le hook.
        if (!isExportInProgressError(error)) toast.error(REQUEST_EXPORT_ERROR);
      },
    });
  }

  return (
    <section className="flex max-w-3xl flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{TITLE}</h2>
      <p className="text-sm text-slate-600">{BODY}</p>
      {list.monthly.available && <p className="text-xs text-slate-500">{EMAIL_HELP}</p>}

      <div>
        <Button onClick={handleRequest} disabled={inProgress}>
          {inProgress ? PENDING_LABEL : REQUEST_LABEL}
        </Button>
      </div>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>

      {list.rgpd.length === 0 ? (
        <div className="flex flex-col gap-1 border-t border-slate-200 pt-4">
          <p className="text-sm font-semibold text-slate-900">{EMPTY_STATE}</p>
          <p className="text-sm text-slate-500">{EMPTY_STATE_BODY}</p>
        </div>
      ) : (
        <ul className="flex flex-col">
          {list.rgpd.map((dto) => (
            <ExportRow key={dto.id} dto={dto} />
          ))}
        </ul>
      )}
    </section>
  );
}
