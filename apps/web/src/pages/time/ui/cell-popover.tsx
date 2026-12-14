import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Lock, Plus } from "lucide-react";
import { formatDuration, type TimeEntryViewDto } from "@nolvi/shared";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { billingBadge, dayHeader, isEditableEntry, lockReason, type GridRowSeed } from "@/entities/time-entry/model";
import { LOCK_TOOLTIPS } from "@/entities/time-entry/status";
import { EM_DASH } from "@/shared/lib/format";
import { DeleteEntryDialog } from "./delete-entry-dialog";
import { EditableLine, NewLine } from "./popover-entry-lines";

// Popover d'une cellule à plusieurs saisies ou contenant une saisie verrouillée (Surface 5, D-06).
// Les saisies modifiables s'éditent une par une ; les verrouillées (D-12) et tout le popover en lecture
// seule n'exposent aucun contrôle. L'AlertDialog de suppression vit hors du PopoverContent : il survit
// à la fermeture du popover provoquée par le focus qui passe dans la boîte de dialogue.

const TOOLTIP_DELAY_MS = 300;

// Saisie verrouillée (soumise, approuvée, facturée) ou affichage en lecture seule : aucun contrôle d'édition (D-12).
function StaticLine({ entry }: { entry: TimeEntryViewDto }) {
  const reason = lockReason(entry);
  const badge = billingBadge(entry);
  const description = entry.description?.trim() ? entry.description : null;
  return (
    <div className="flex items-center gap-2 text-sm text-slate-500">
      <span className="w-20 shrink-0 text-center tabular-nums">{formatDuration(entry.durationMinutes)}</span>
      <span className="min-w-0 flex-1 truncate">{description ?? EM_DASH}</span>
      <Badge className={badge.badge}>{badge.label}</Badge>
      {reason !== null && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex cursor-help" tabIndex={0} role="img" aria-label={LOCK_TOOLTIPS[reason]}>
              <Lock className="h-4 w-4 text-slate-400" />
            </span>
          </TooltipTrigger>
          <TooltipContent>{LOCK_TOOLTIPS[reason]}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

interface CellPopoverProps {
  row: GridRowSeed;
  day: string;
  entries: TimeEntryViewDto[];
  readOnly: boolean;
  trigger: ReactNode;
}

export function CellPopover({ row, day, entries, readOnly, trigger }: CellPopoverProps) {
  const { t } = useTranslation();
  const [newLineIds, setNewLineIds] = useState<number[]>([]);
  const nextLineId = useRef(0);
  const [pendingDelete, setPendingDelete] = useState<TimeEntryViewDto | null>(null);

  const total = entries.reduce((sum, entry) => sum + entry.durationMinutes, 0);
  const title = `${row.projectTitle}${row.taskTitle ? ` · ${row.taskTitle}` : ""} · ${dayHeader(day).full}`;

  const addLine = () => {
    nextLineId.current += 1;
    const id = nextLineId.current;
    setNewLineIds((ids) => [...ids, id]);
  };
  const removeLine = (id: number) => setNewLineIds((ids) => ids.filter((existing) => existing !== id));

  return (
    <>
      <Popover>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent className="w-96 p-4">
          <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
            <p className="text-xs font-semibold text-slate-500">{title}</p>
            <div className="mt-3 flex flex-col gap-2">
              {entries.map((entry) =>
                readOnly || !isEditableEntry(entry) ? (
                  <StaticLine key={entry.id} entry={entry} />
                ) : (
                  <EditableLine key={entry.id} entry={entry} onDelete={setPendingDelete} />
                ),
              )}
              {!readOnly &&
                newLineIds.map((id) => (
                  <NewLine key={`new-${id}`} row={row} day={day} onClose={() => removeLine(id)} />
                ))}
            </div>
            <div className="mt-3 flex items-center justify-between">
              {readOnly ? (
                <span />
              ) : (
                <Button variant="ghost" size="sm" onClick={addLine}>
                  <Plus className="mr-1 h-4 w-4" />
                  {t("time:popover.add_entry")}
                </Button>
              )}
              <span className="text-sm font-semibold tabular-nums">{formatDuration(total)}</span>
            </div>
          </TooltipProvider>
        </PopoverContent>
      </Popover>

      <DeleteEntryDialog entry={pendingDelete} onClose={() => setPendingDelete(null)} />
    </>
  );
}
