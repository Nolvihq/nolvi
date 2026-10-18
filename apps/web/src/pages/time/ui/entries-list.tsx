import { useState } from "react";
import { Clock, Lock, Pencil, Send, Trash2 } from "lucide-react";
import { formatDuration, TimeEntryStatus, type TimeEntryViewDto } from "@kessel/shared";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/lib/utils";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import {
  useDeleteTimeEntry,
  useSubmitTimeEntry,
  useTimeEntries,
  type TimeEntriesParams,
} from "@/entities/time-entry/api";
import { billingBadge, canActOnList, isEditableEntry, lockReason } from "@/entities/time-entry/model";
import { LOCK_TOOLTIPS, REJECTED_TOOLTIP, TIME_ENTRY_STATUS_META } from "@/entities/time-entry/status";
import { EM_DASH, formatDateFr } from "@/entities/profitability/model";
import { EditEntryDialog } from "./edit-entry-dialog";

// Onglet « Liste » (TIME-05, D-04, 05-UI-SPEC Surface 6) : saisies de la semaine affichée.
// Lignes verrouillées (soumises, approuvées, facturées) strictement en lecture seule (D-12).
// Les actions n'apparaissent que si !readOnly (membre consulté, D-10) et !isViewer ; le serveur reste
// l'autorité (403 -> toast « verrouillée » + rafraîchissement, géré par les hooks).

const SKELETON_ROWS = 5;
const YMD_LENGTH = 10;
const TOOLTIP_DELAY_MS = 300;
const ACTION_BUTTON_CLASS = "w-9 px-0";

interface EntriesListProps {
  params: TimeEntriesParams;
  readOnly: boolean;
}

export function EntriesList({ params, readOnly }: EntriesListProps) {
  const { data, isPending, isError, isPlaceholderData, refetch } = useTimeEntries(params);
  const { isViewer } = useActiveRole();
  const [editing, setEditing] = useState<TimeEntryViewDto | null>(null);
  const [pendingDelete, setPendingDelete] = useState<TimeEntryViewDto | null>(null);
  const deleteEntry = useDeleteTimeEntry();
  const submitEntry = useSubmitTimeEntry();

  const canAct = canActOnList({ readOnly, isViewer, isPlaceholderData });

  return (
    <div>
      <TableContainer className={cn(isPlaceholderData && "pointer-events-none opacity-60")}>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError
            onRetry={() => refetch()}
            heading="Impossible de charger le temps."
            retryLabel="Réessayer le chargement"
          />
        ) : data.length === 0 ? (
          <EmptyState />
        ) : (
          <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
            <Table aria-busy={isPlaceholderData}>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Projet / tâche</TableHead>
                  <TableHead>Description</TableHead>
                  <TableHead className="text-right">Durée</TableHead>
                  <TableHead>Facturable</TableHead>
                  <TableHead>Statut</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((entry) => (
                  <EntryRow
                    key={entry.id}
                    entry={entry}
                    canAct={canAct}
                    readOnly={readOnly}
                    submitting={submitEntry.isPending}
                    onEdit={setEditing}
                    onSubmit={(id) => submitEntry.mutate(id)}
                    onDelete={setPendingDelete}
                  />
                ))}
              </TableBody>
            </Table>
          </TooltipProvider>
        )}
      </TableContainer>

      <EditEntryDialog
        entry={editing}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      />

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer cette saisie ?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete
                ? `${formatDuration(pendingDelete.durationMinutes)} sur « ${pendingDelete.projectTitle} » le ${formatDateFr(
                    pendingDelete.date.slice(0, YMD_LENGTH),
                  )} seront supprimées définitivement.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={deleteEntry.isPending}>
                Conserver la saisie
              </Button>
            </AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                className={cn("bg-red-600 text-white hover:bg-red-600/90")}
                disabled={deleteEntry.isPending}
                onClick={(e) => {
                  e.preventDefault();
                  if (!pendingDelete) return;
                  deleteEntry.mutate(pendingDelete.id, { onSuccess: () => setPendingDelete(null) });
                }}
              >
                Supprimer la saisie
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

interface EntryRowProps {
  entry: TimeEntryViewDto;
  canAct: boolean;
  readOnly: boolean;
  submitting: boolean;
  onEdit: (entry: TimeEntryViewDto) => void;
  onSubmit: (id: string) => void;
  onDelete: (entry: TimeEntryViewDto) => void;
}

function EntryRow({ entry, canAct, readOnly, submitting, onEdit, onSubmit, onDelete }: EntryRowProps) {
  const description = entry.description?.trim() ? entry.description : null;
  return (
    <TableRow className="h-11">
      <TableCell className="tabular-nums">{formatDateFr(entry.date.slice(0, YMD_LENGTH))}</TableCell>
      <TableCell>
        <p className="text-sm font-semibold text-slate-900">{entry.projectTitle}</p>
        <p className="text-xs text-slate-500">{entry.taskTitle ?? "Sans tâche"}</p>
      </TableCell>
      <TableCell>
        {description ? (
          <p className="max-w-xs truncate">{description}</p>
        ) : (
          <span className="text-slate-400">{EM_DASH}</span>
        )}
      </TableCell>
      <TableCell className="text-right font-semibold tabular-nums">
        {formatDuration(entry.durationMinutes)}
      </TableCell>
      <TableCell>{entry.billable ? "Oui" : "Non"}</TableCell>
      <TableCell>
        <StatusBadge entry={entry} />
      </TableCell>
      <TableCell className="text-right">
        <RowActions
          entry={entry}
          canAct={canAct}
          readOnly={readOnly}
          submitting={submitting}
          onEdit={onEdit}
          onSubmit={onSubmit}
          onDelete={onDelete}
        />
      </TableCell>
    </TableRow>
  );
}

// D-12/D-14 : le badge de facturation (« En brouillon » / « Facturé ») prime sur le statut ; il dérive de invoiceStatus.
function StatusBadge({ entry }: { entry: TimeEntryViewDto }) {
  if (entry.invoiceStatus !== null) {
    const billing = billingBadge(entry);
    return (
      <Badge className={billing.badge}>
        <Lock className="mr-1 h-3 w-3" />
        {billing.label}
      </Badge>
    );
  }
  const meta = TIME_ENTRY_STATUS_META[entry.status];
  const badge = <Badge className={meta.badge}>{meta.label}</Badge>;
  if (entry.status !== TimeEntryStatus.REJECTED) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help">{badge}</span>
      </TooltipTrigger>
      <TooltipContent>{REJECTED_TOOLTIP}</TooltipContent>
    </Tooltip>
  );
}

function RowActions({ entry, canAct, readOnly, submitting, onEdit, onSubmit, onDelete }: EntryRowProps) {
  if (isEditableEntry(entry)) {
    if (!canAct) return null;
    return (
      <div className="flex justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          className={ACTION_BUTTON_CLASS}
          aria-label="Modifier la saisie"
          onClick={() => onEdit(entry)}
        >
          <Pencil className="h-4 w-4" />
        </Button>
        {entry.status === TimeEntryStatus.DRAFT && (
          <Button
            variant="ghost"
            size="sm"
            className={ACTION_BUTTON_CLASS}
            aria-label="Soumettre la saisie"
            disabled={submitting}
            onClick={() => onSubmit(entry.id)}
          >
            <Send className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className={ACTION_BUTTON_CLASS}
          aria-label="Supprimer la saisie"
          onClick={() => onDelete(entry)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    );
  }

  const reason = lockReason(entry);
  if (readOnly || reason === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="inline-flex cursor-help"
          tabIndex={0}
          role="img"
          aria-label={LOCK_TOOLTIPS[reason]}
        >
          <Lock className="h-4 w-4 text-slate-400" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{LOCK_TOOLTIPS[reason]}</TooltipContent>
    </Tooltip>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center">
      <Clock className="h-10 w-10 text-slate-300" />
      <p className="text-sm font-semibold text-slate-900">Aucune saisie cette semaine</p>
      <p className="text-sm text-slate-500">
        Démarrez un chrono ou saisissez votre temps dans la grille.
      </p>
    </div>
  );
}

function LoadingState() {
  return (
    <div>
      {Array.from({ length: SKELETON_ROWS }).map((_, i) => (
        <div key={i} className="flex items-center border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
    </div>
  );
}
