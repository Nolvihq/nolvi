import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Lock } from "lucide-react";
import { formatDuration, TimeEntryStatus, type TimeEntryViewDto } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/utils";
import { useCreateTimeEntry, useDeleteTimeEntry, useUpdateTimeEntry } from "@/entities/time-entry/api";
import {
  classifyCell,
  commitCell,
  dayHeader,
  isEditableEntry,
  rowKey,
  type GridRowSeed,
} from "@/entities/time-entry/model";
import { isCellLocked, nextCellLock, type CellLock, type CellLockEvent } from "./cell-lock";
import { CellPopover } from "./cell-popover";
import { useSyncedText } from "./use-synced-text";

// Cellule jour de la grille (Surface 4, D-06). La décision de validation est entièrement déléguée aux
// fonctions pures `classifyCell` / `commitCell` : 0 ou 1 saisie modifiable -> champ en place ; tout le reste
// -> bouton + popover (jamais de fusion). Un viewer ou un membre consulté ne voit que du texte (D-10).

const SYNC_FALLBACK_MS = 4000;
const REJECTED_CLASS = "border-amber-300 bg-amber-50";
const EMPTY_PLACEHOLDER = "–";

export interface GridCellProps {
  row: GridRowSeed;
  day: string;
  column: number;
  entries: TimeEntryViewDto[];
  readOnly: boolean;
  disabled?: boolean;
  onInvalid: (message: string | null) => void;
  onEnterNext?: () => void;
}

function sumMinutes(entries: readonly TimeEntryViewDto[]): number {
  return entries.reduce((total, entry) => total + entry.durationMinutes, 0);
}

function cellLabel(row: GridRowSeed, day: string): string {
  return `${row.projectTitle}${row.taskTitle ? `, ${row.taskTitle}` : ""}, ${dayHeader(day).full}`;
}

export function GridCell(props: GridCellProps) {
  const { entries, readOnly } = props;
  const kind = classifyCell(entries);
  const rejected = entries.some((entry) => entry.status === TimeEntryStatus.REJECTED);

  if (kind === "popover") return <PopoverCell {...props} rejected={rejected} />;
  if (readOnly) return <StaticCell entries={entries} rejected={rejected} />;
  return <EditableCell {...props} rejected={rejected} />;
}

function StaticCell({ entries, rejected }: { entries: TimeEntryViewDto[]; rejected: boolean }) {
  const total = sumMinutes(entries);
  return (
    <span
      className={cn(
        "flex h-9 items-center justify-center rounded-md text-sm tabular-nums",
        total === 0 ? "text-slate-400" : "text-slate-900",
        rejected && REJECTED_CLASS,
      )}
    >
      {total === 0 ? EMPTY_PLACEHOLDER : formatDuration(total)}
    </span>
  );
}

function PopoverCell({ row, day, column, entries, readOnly, rejected }: GridCellProps & { rejected: boolean }) {
  const { t } = useTranslation();
  const total = sumMinutes(entries);
  const allLocked = entries.every((entry) => !isEditableEntry(entry));
  const allNonBillable = entries.every((entry) => !entry.billable);
  const count = entries.length;

  const trigger = (
    <Button
      variant="ghost"
      className={cn(
        "h-9 w-full gap-1 px-1 tabular-nums",
        allLocked && "text-slate-500",
        rejected && REJECTED_CLASS,
      )}
      aria-label={t("time:cell.open_detail", { label: cellLabel(row, day), duration: formatDuration(total), count })}
      data-grid-col={column}
      data-grid-row={rowKey(row.projectId, row.taskId)}
    >
      <span>{formatDuration(total)}</span>
      {count > 1 && <span className="text-xs text-slate-500">×{count}</span>}
      {allNonBillable && (
        <span className="text-xs text-slate-500" aria-label={t("time:cell.non_billable")}>
          {t("time:cell.non_billable_short")}
        </span>
      )}
      {allLocked && <Lock className="h-3 w-3 text-slate-400" />}
    </Button>
  );

  return <CellPopover row={row} day={day} entries={entries} readOnly={readOnly} trigger={trigger} />;
}

type EditableCellProps = GridCellProps & { rejected: boolean };

function EditableCell({
  row,
  day,
  column,
  entries,
  disabled = false,
  rejected,
  onInvalid,
  onEnterNext,
}: EditableCellProps) {
  const { t } = useTranslation();
  const existing = entries[0];
  const serverText = existing ? formatDuration(existing.durationMinutes) : "";
  const signature = entries.map((entry) => `${entry.id}:${entry.durationMinutes}`).join("|");

  const [draft, setDraft] = useSyncedText(serverText);
  const [invalid, setInvalid] = useState(false);
  // `lockRef` bloque le blur qui suit Entrée (double validation) ; `lock` pilote l'affichage pending.
  // Le verrou tient pendant toute la mutation (aucun timer) puis jusqu'au retour des données serveur
  // (signature des saisies) ou, à défaut, SYNC_FALLBACK_MS après le succès (WR-01).
  const lockRef = useRef<CellLock>("idle");
  const [lock, setLock] = useState<CellLock>("idle");
  const busy = isCellLocked(lock);
  const dispatch = (event: CellLockEvent) => {
    lockRef.current = nextCellLock(lockRef.current, event);
    setLock(lockRef.current);
  };

  const create = useCreateTimeEntry();
  const update = useUpdateTimeEntry();
  const remove = useDeleteTimeEntry();

  useEffect(() => {
    dispatch("server-synced");
  }, [signature]);

  useEffect(() => {
    if (lock !== "syncing") return;
    const timer = setTimeout(() => dispatch("sync-timeout"), SYNC_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [lock]);

  const clearMessage = () => {
    setInvalid(false);
    onInvalid(null);
  };

  const restore = () => {
    setDraft(serverText);
    clearMessage();
  };

  // Retourne false quand la saisie est refusée : Entrée ne déplace alors pas le focus.
  const commit = (): boolean => {
    if (isCellLocked(lockRef.current)) return true;
    const action = commitCell(draft, entries);
    const settle = (display: string) => ({
      onSuccess: () => {
        setDraft(display);
        dispatch("success");
      },
      onError: () => {
        setDraft(serverText);
        dispatch("error");
      },
    });

    switch (action.kind) {
      case "none":
        restore();
        return true;
      case "invalid":
        setInvalid(true);
        onInvalid(action.message);
        return false;
      case "refuse-description":
        setDraft(serverText);
        setInvalid(false);
        onInvalid(action.message);
        return false;
      case "create":
        clearMessage();
        dispatch("commit");
        create.mutate(
          {
            projectId: row.projectId,
            taskId: row.taskId,
            date: day,
            durationMinutes: action.minutes,
            billable: true,
          },
          settle(formatDuration(action.minutes)),
        );
        return true;
      case "patch":
        clearMessage();
        dispatch("commit");
        update.mutate({ id: action.id, patch: { durationMinutes: action.minutes } }, settle(formatDuration(action.minutes)));
        return true;
      case "delete":
        clearMessage();
        dispatch("commit");
        remove.mutate(action.id, settle(""));
        return true;
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (commit()) onEnterNext?.();
    } else if (event.key === "Escape") {
      event.preventDefault();
      restore();
    }
  };

  return (
    <Input
      type="text"
      inputMode="decimal"
      className={cn(
        "h-9 px-1 text-center tabular-nums border-transparent hover:border-slate-200 focus-visible:border-slate-400",
        rejected && REJECTED_CLASS,
        invalid && "border-red-400",
        busy && "opacity-60",
      )}
      placeholder={EMPTY_PLACEHOLDER}
      value={draft}
      aria-label={t("time:cell.duration_label", { label: cellLabel(row, day) })}
      aria-invalid={invalid}
      aria-busy={busy}
      disabled={disabled || busy}
      data-grid-col={column}
      data-grid-row={rowKey(row.projectId, row.taskId)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        commit();
      }}
      onKeyDown={handleKeyDown}
    />
  );
}
