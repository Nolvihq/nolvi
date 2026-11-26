import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Plus, X } from "lucide-react";
import { formatDuration, type WeekBounds } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { PageError } from "@/shared/ui/page-states";
import { Skeleton } from "@/shared/ui/skeleton";
import { toast } from "@/shared/ui/sonner";
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { cn } from "@/shared/lib/utils";
import { useActiveRole } from "@/shared/lib/use-is-owner";
import { SubmitWeekButton } from "@/features/submit-week/ui/submit-week-button";
import { useTimeEntries, type TimeEntriesParams } from "@/entities/time-entry/api";
import {
  buildGrid,
  dayHeader,
  rowKey,
  weekSummary,
  type GridRow,
  type GridRowSeed,
} from "@/entities/time-entry/model";
import { DraftRow, EMPTY_DRAFT, type DraftState } from "./draft-row";
import { GridCell } from "./grid-cell";
import { GridFooter } from "./grid-footer";
import { isWeekendColumn } from "./grid-layout";

// Onglet « Grille » (TIME-05, Surface 4) : une ligne par projet/tâche, 7 cellules jour, totaux de ligne / jour /
// semaine. Les lignes ajoutées localement (D-07) ne sont pas persistées tant qu'elles sont vides. Lecture seule
// pour un membre consulté (D-10) ou un viewer réel (`useActiveRole`) ; le serveur reste
// l'autorité (403 -> toast + rafraîchissement, géré par les hooks).

const SKELETON_ROWS = 4;

interface TimeGridProps {
  params: TimeEntriesParams;
  bounds: WeekBounds;
  today: string;
  readOnly: boolean;
}

function gridInputs(container: HTMLElement | null, column: string): HTMLElement[] {
  if (container === null) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(`[data-grid-col="${column}"]:not(:disabled)`));
}

export function TimeGrid({ params, bounds, today, readOnly }: TimeGridProps) {
  const { t } = useTranslation();
  const { data, isPending, isError, isPlaceholderData, refetch } = useTimeEntries(params);
  const { isViewer } = useActiveRole();
  const locked = readOnly || isViewer;

  // Lignes locales (D-07) + lignes déjà vues : une ligne ne disparaît pas quand sa dernière cellule est vidée.
  const [extraRows, setExtraRows] = useState<GridRowSeed[]>([]);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const contextKey = `${params.userId ?? "me"}|${params.from}`;
  const [seenContext, setSeenContext] = useState(contextKey);
  if (seenContext !== contextKey) {
    setSeenContext(contextKey);
    setExtraRows([]);
    setDraft(null);
    setMessage(null);
  }

  const model = useMemo(() => buildGrid(data ?? [], bounds.days, extraRows), [data, bounds.days, extraRows]);
  const summary = useMemo(() => weekSummary(data ?? []), [data]);

  // Les lignes issues des données sont mémorisées (jamais depuis des données de remplacement d'une autre
  // semaine / d'un autre membre) pour rester affichées si leur dernière cellule est vidée.
  const knownKeys = new Set(extraRows.map((seed) => rowKey(seed.projectId, seed.taskId)));
  const unseen = model.rows.filter((row) => !knownKeys.has(row.key));
  if (seenContext === contextKey && !isPlaceholderData && unseen.length > 0) {
    setExtraRows([...extraRows, ...unseen.map(toSeed)]);
  }

  const showDraft = draft !== null && (draft.duplicate || !knownKeys.has(rowKey(draft.projectId, draft.taskId)));

  const focusCell = (key: string, column: number, delta: number) => {
    const inputs = gridInputs(containerRef.current, String(column));
    const index = inputs.findIndex((input) => input.dataset.gridRow === key);
    if (index < 0) return;
    inputs[index + delta]?.focus();
  };

  const focusRow = (key: string) => {
    const first = containerRef.current?.querySelector<HTMLElement>(`[data-grid-row="${key}"]:not(:disabled)`);
    first?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTableSectionElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const { gridCol, gridRow } = (event.target as HTMLElement).dataset;
    if (gridCol === undefined || gridRow === undefined) return;
    event.preventDefault();
    focusCell(gridRow, Number(gridCol), event.key === "ArrowDown" ? 1 : -1);
  };

  const handleDraftChange = (next: GridRowSeed) => {
    const key = rowKey(next.projectId, next.taskId);
    const duplicate = model.rows.some((row) => row.key === key);
    setDraft({ ...next, duplicate });
    if (duplicate) {
      toast(t("time:grid.duplicate_row"));
      focusRow(key);
    }
  };

  const startDraft = () => setDraft(EMPTY_DRAFT);
  const isEmpty = model.rows.length === 0 && !showDraft;

  if (isPending) return <LoadingState />;
  if (isError) {
    return (
      <TableContainer>
        <PageError
          onRetry={() => refetch()}
          heading={t("time:grid.load_error")}
          retryLabel={t("time:grid.retry_load")}
        />
      </TableContainer>
    );
  }
  if (isEmpty) return <EmptyState locked={locked} onAddRow={startDraft} />;

  return (
    <div ref={containerRef}>
      <p role="status" className="min-h-4 pb-1 text-xs text-red-600">
        {message}
      </p>
      <TableContainer className={cn("overflow-x-auto", isPlaceholderData && "pointer-events-none opacity-60")}>
        <Table aria-busy={isPlaceholderData}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="sticky left-0 z-10 min-w-60 bg-white">
                {t("time:grid.project_task")}
              </TableHead>
              {bounds.days.map((day, index) => (
                <DayHead key={day} day={day} isToday={day === today} isWeekend={isWeekendColumn(index)} />
              ))}
              <TableHead scope="col" className="w-24 text-right">
                {t("time:grid.total")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody onKeyDown={handleKeyDown}>
            {model.rows.map((row) => (
              <GridBodyRow
                key={row.key}
                row={row}
                days={bounds.days}
                locked={locked}
                onInvalid={setMessage}
                onEnterNext={(column) => focusCell(row.key, column, 1)}
              />
            ))}
            {showDraft && draft !== null && !locked && (
              <DraftRow
                draft={draft}
                days={bounds.days}
                onChange={handleDraftChange}
                onInvalid={setMessage}
                removeButton={
                  <Button
                    variant="ghost"
                    size="sm"
                    className="w-9 shrink-0 px-0"
                    aria-label={t("time:grid.remove_row")}
                    onClick={() => setDraft(null)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                }
              />
            )}
          </TableBody>
          <tfoot className="border-t border-slate-200 bg-slate-50 font-semibold">
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-slate-50 px-4 py-2 text-left text-sm">
                {t("time:grid.total")}
              </th>
              {model.dayTotals.map((minutes, index) => (
                <TotalCell key={bounds.days[index]} minutes={minutes} className="px-1 text-center" />
              ))}
              <TotalCell minutes={model.weekTotal} className="px-4 text-right" strong />
            </tr>
          </tfoot>
        </Table>
      </TableContainer>

      <GridFooter
        summary={summary}
        locked={locked}
        addDisabled={showDraft}
        onAddRow={startDraft}
        submitAction={
          <SubmitWeekButton
            from={params.from}
            to={params.to}
            draftCount={summary.draftCount}
            draftMinutes={summary.draftMinutes}
          />
        }
      />
    </div>
  );
}

interface DayHeadProps {
  day: string;
  isToday: boolean;
  isWeekend: boolean;
}

// Le jour courant porte aria-current="date" (lecteurs d'écran) et un fond plus marqué.
function DayHead({ day, isToday, isWeekend }: DayHeadProps) {
  const header = dayHeader(day);
  const className = cn("min-w-20 px-1 text-center", isWeekend && "bg-slate-50", isToday && "bg-slate-100");
  if (isToday) {
    return (
      <TableHead scope="col" aria-label={header.full} aria-current="date" className={className}>
        {header.short}
      </TableHead>
    );
  }
  return (
    <TableHead scope="col" aria-label={header.full} className={className}>
      {header.short}
    </TableHead>
  );
}

function toSeed(row: GridRow): GridRowSeed {
  return { projectId: row.projectId, projectTitle: row.projectTitle, taskId: row.taskId, taskTitle: row.taskTitle };
}

interface GridBodyRowProps {
  row: GridRow;
  days: string[];
  locked: boolean;
  onInvalid: (message: string | null) => void;
  onEnterNext: (column: number) => void;
}

function GridBodyRow({ row, days, locked, onInvalid, onEnterNext }: GridBodyRowProps) {
  const { t } = useTranslation();
  return (
    <TableRow className="h-11">
      <th scope="row" className="sticky left-0 z-10 min-w-60 bg-white px-4 py-1 text-left align-middle font-normal">
        <p className="max-w-56 truncate text-sm font-semibold text-slate-900">{row.projectTitle}</p>
        <p className="max-w-56 truncate text-xs text-slate-500">{row.taskTitle ?? t("time:grid.no_task")}</p>
      </th>
      {row.cells.map((entries, index) => (
        <TableCell key={days[index]} className={cn("p-0.5", isWeekendColumn(index) && "bg-slate-50")}>
          <GridCell
            row={row}
            day={days[index]}
            column={index}
            entries={entries}
            readOnly={locked}
            onInvalid={onInvalid}
            onEnterNext={() => onEnterNext(index)}
          />
        </TableCell>
      ))}
      <TableCell className={cn("text-right font-semibold tabular-nums", row.totalMinutes === 0 && "text-slate-400")}>
        {formatDuration(row.totalMinutes)}
      </TableCell>
    </TableRow>
  );
}

interface TotalCellProps {
  minutes: number;
  className: string;
  strong?: boolean;
}

function TotalCell({ minutes, className, strong = false }: TotalCellProps) {
  return (
    <td
      className={cn(
        "py-2 text-sm tabular-nums",
        className,
        minutes === 0 ? "text-slate-400" : strong ? "text-slate-900" : "text-slate-700",
      )}
    >
      {formatDuration(minutes)}
    </td>
  );
}

function EmptyState({ locked, onAddRow }: { locked: boolean; onAddRow: () => void }) {
  const { t } = useTranslation();
  return (
    <TableContainer>
      <div className="flex flex-col items-center gap-2 py-12 text-center">
        <Clock className="h-10 w-10 text-slate-300" />
        <p className="text-sm font-semibold text-slate-900">{t("time:grid.empty_title")}</p>
        <p className="text-sm text-slate-500">{t("time:grid.empty_body")}</p>
        {!locked && (
          <Button variant="outline" className="mt-1" onClick={onAddRow}>
            <Plus className="mr-1 h-4 w-4" />
            {t("time:grid.add_row")}
          </Button>
        )}
      </div>
    </TableContainer>
  );
}

function LoadingState() {
  return (
    <TableContainer>
      {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
        <div key={index} className="flex items-center border-b border-slate-100 px-4 last:border-0">
          <Skeleton className="h-11 w-full" />
        </div>
      ))}
    </TableContainer>
  );
}
