import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { OrgExportDto, OrgExportListDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Switch } from "@/shared/ui/switch";
import { toast } from "@/shared/ui/sonner";
import { useRerunMonthlyExport, useSetMonthlyExport } from "@/entities/org-exports/api";
import {
  exportStatusView,
  isExportInProgress,
  periodLabel,
  rerunErrorMessage,
  setMonthlyErrorMessage,
  withDe,
} from "@/entities/org-exports/model";
import { ExportDownloadLink, ExportIssue, ExportStatusBadge } from "./export-row-parts";

// Carte 2 : export mensuel des factures (RGPD-04, D-20, D-21, U-10, U-28). Réglage à effet immédiat (sans bouton
// Enregistrer), relance d'un mois passé sans confirmation, historique des 12 derniers mois.
// La relance reste permise quand l'export mensuel est désactivé (04-FIXES-W9 item 33) ; seule l'absence de SMTP
// la rend impossible (409 SMTP_NOT_CONFIGURED côté API).

const SWITCH_ID = "export-mensuel-enabled";
const SELECT_ID = "export-mensuel-period";
const TITLE = "Export mensuel des factures";
const BODY =
  "Le 1er du mois, vous recevez par email une archive ZIP des factures, avoirs et factures d'acompte émis le mois précédent (PDF et Factur-X). Si l'archive est trop volumineuse, l'email contient un lien de téléchargement à la place de la pièce jointe.";
const SWITCH_LABEL = "Recevoir l'export chaque mois";
const ARCHIVE_NOTICE = "Conservez ces archives chez vous : Kessel n'est pas votre archive légale.";
const NO_SMTP_NOTICE = "L'export mensuel nécessite l'envoi d'emails, non configuré sur cette instance.";
const RERUN_LABEL = "Relancer un mois passé";
const RERUN_BUTTON = "Relancer l'export";
const RERUN_PENDING = "Relance…";
const RERUN_WHILE_DISABLED = "Vous pouvez relancer un mois passé même quand l'export mensuel est désactivé.";
const EMPTY_STATE = "Aucun export mensuel pour l'instant. Le premier part à la prochaine échéance mensuelle.";

function switchHelp(recipient: string | null): string {
  return recipient ? `Envoyé à ${recipient}. ${ARCHIVE_NOTICE}` : ARCHIVE_NOTICE;
}

function HistoryRow({ dto }: { dto: OrgExportDto }) {
  const view = exportStatusView(dto, "monthly");
  const label = dto.period ? periodLabel(dto.period) : "Mois inconnu";

  return (
    <li className="flex flex-col gap-1 border-t border-slate-200 py-3 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm text-slate-900">{label}</span>
        <ExportStatusBadge view={view} />
        {view.canDownload && (
          <span className="sm:ml-auto">
            <ExportDownloadLink id={dto.id} label={`Télécharger l'archive ${withDe(label)}`} />
          </span>
        )}
      </div>
      <ExportIssue view={view} />
    </li>
  );
}

function RerunBlock({ list }: { list: OrgExportListDto }) {
  const { monthly } = list;
  const { mutate: rerun, isPending } = useRerunMonthlyExport();
  const [selected, setSelected] = useState<string | null>(null);

  const period = selected !== null && monthly.periods.includes(selected) ? selected : (monthly.periods[0] ?? null);
  const busy = list.invoices.some((dto) => dto.period === period && isExportInProgress(dto));
  const canRerun = monthly.available && period !== null && !busy && !isPending;

  function handleRerun() {
    if (period === null) return;
    rerun(period, {
      onSuccess: () => toast.success(`Export ${withDe(periodLabel(period))} relancé. Vous le recevrez par email.`),
      onError: (error) => toast.error(rerunErrorMessage(error)),
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={SELECT_ID}>{RERUN_LABEL}</Label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="sm:w-56">
          <Select value={period ?? ""} onValueChange={setSelected} disabled={!monthly.available || period === null}>
            <SelectTrigger id={SELECT_ID}>
              <SelectValue placeholder="Aucun mois disponible" />
            </SelectTrigger>
            <SelectContent>
              {monthly.periods.map((value) => (
                <SelectItem key={value} value={value}>
                  {periodLabel(value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" onClick={handleRerun} disabled={!canRerun}>
          {isPending ? RERUN_PENDING : RERUN_BUTTON}
        </Button>
      </div>
      {monthly.available && !monthly.enabled && <p className="text-xs text-slate-500">{RERUN_WHILE_DISABLED}</p>}
    </div>
  );
}

export function MonthlyExportCard({ list }: { list: OrgExportListDto }) {
  const { monthly } = list;
  const { mutate: setEnabled, isPending } = useSetMonthlyExport();

  function handleChange(checked: boolean) {
    setEnabled(checked, {
      onSuccess: () => toast.success(checked ? "Export mensuel activé." : "Export mensuel désactivé."),
      onError: (error) => toast.error(setMonthlyErrorMessage(error)),
    });
  }

  return (
    <section id="export-mensuel" className="flex max-w-3xl scroll-mt-20 flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-base font-semibold text-slate-900">{TITLE}</h2>
      <p className="text-sm text-slate-600">{BODY}</p>

      {!monthly.available && (
        <p
          role="status"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-700"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{NO_SMTP_NOTICE}</span>
        </p>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-3">
          <Switch
            id={SWITCH_ID}
            checked={monthly.enabled}
            onCheckedChange={handleChange}
            disabled={!monthly.available || isPending}
            aria-describedby={`${SWITCH_ID}-help`}
          />
          <Label htmlFor={SWITCH_ID}>{SWITCH_LABEL}</Label>
        </div>
        <p id={`${SWITCH_ID}-help`} className="break-words text-xs text-slate-500">
          {switchHelp(monthly.recipient)}
        </p>
      </div>

      <RerunBlock list={list} />

      {list.invoices.length > 0 ? (
        <ul className="flex flex-col">
          {list.invoices.map((dto) => (
            <HistoryRow key={dto.id} dto={dto} />
          ))}
        </ul>
      ) : (
        monthly.enabled && <p className="border-t border-slate-200 pt-4 text-sm text-slate-500">{EMPTY_STATE}</p>
      )}
    </section>
  );
}
