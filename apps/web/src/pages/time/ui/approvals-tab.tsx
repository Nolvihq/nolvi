import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";
import { formatDuration, type TimeEntryViewDto } from "@kessel/shared";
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
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageError } from "@/shared/ui/page-states";
import { toast } from "@/shared/ui/sonner";
import {
  approveTimeEntry,
  rejectTimeEntry,
  useApprovals,
  useInvalidateTimeEntries,
} from "@/entities/time-entry/api";
import { BATCH_CONCURRENCY, runInBatches } from "@/entities/time-entry/model";
import { EM_DASH, formatDate } from "@/shared/lib/format";

// Onglet « À approuver » (TIME-05, D-14, 05-UI-SPEC Surface 7). Rendu uniquement pour un owner confirmé ;
// le serveur reste l'autorité (assertOwner sur la file, l'approbation et le rejet).
// A-10 : file triée par date croissante, plafonnée à 200 côté serveur. A-11 : rejet sans motif.
// A-12 : lot = appels unitaires (5 en parallèle), non atomique ; les échecs restent cochés.

const SKELETON_ROWS = 5;
const YMD_LENGTH = 10;
const APPROVALS_LIMIT = 200;
const ACTION_BUTTON_CLASS = "px-2";

type Decision = "approve" | "reject";

const DECISION_WORKERS: Record<Decision, (id: string) => Promise<unknown>> = {
  approve: approveTimeEntry,
  reject: rejectTimeEntry,
};

export function ApprovalsTab() {
  const { t } = useTranslation();
  const { data, isPending, isError, refetch } = useApprovals(true);
  const invalidate = useInvalidateTimeEntries();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [confirmReject, setConfirmReject] = useState(false);

  // Sélection effective : on ignore les ids qui ont quitté la file (traités ailleurs, rafraîchissement).
  const entries = data ?? [];
  const queueIds = new Set(entries.map((entry) => entry.id));
  const selectedIds = [...selected].filter((id) => queueIds.has(id));
  const allSelected = entries.length > 0 && selectedIds.length === entries.length;

  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selectedIds);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(entries.map((entry) => entry.id)) : new Set());
  };

  const process = async (ids: string[], decision: Decision) => {
    if (ids.length === 0 || busy) return;
    setBusy(true);
    try {
      const { ok, failed } = await runInBatches(ids, DECISION_WORKERS[decision], BATCH_CONCURRENCY);
      await invalidate();
      if (ok.length > 0) {
        toast.success(t(decision === "approve" ? "time:approvals.approved" : "time:approvals.rejected", { count: ok.length }));
      }
      if (failed.length > 0) toast.error(t("time:approvals.failed", { count: failed.length }));
      const done = new Set(ok);
      setSelected(new Set(selectedIds.filter((id) => !done.has(id))));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <TableContainer>
        {isPending ? (
          <LoadingState />
        ) : isError ? (
          <PageError
            onRetry={() => refetch()}
            heading={t("time:approvals.load_error")}
            retryLabel={t("time:grid.retry_load")}
          />
        ) : entries.length === 0 ? (
          <EmptyState />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label={t("time:approvals.select_all")}
                    checked={allSelected}
                    disabled={busy}
                    onCheckedChange={toggleAll}
                  />
                </TableHead>
                <TableHead>{t("time:approvals.col_member")}</TableHead>
                <TableHead>{t("time:entries.col.date")}</TableHead>
                <TableHead>{t("time:grid.project_task")}</TableHead>
                <TableHead>{t("time:entries.col.description")}</TableHead>
                <TableHead className="text-right">{t("time:entries.col.duration")}</TableHead>
                <TableHead>{t("time:entries.col.billable")}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry) => (
                <ApprovalRow
                  key={entry.id}
                  entry={entry}
                  checked={selectedIds.includes(entry.id)}
                  busy={busy}
                  onToggle={(checked) => toggle(entry.id, checked)}
                  onDecide={(decision) => void process([entry.id], decision)}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </TableContainer>

      {entries.length >= APPROVALS_LIMIT && (
        <p className="mt-4 text-xs text-slate-500">{t("time:approvals.limit", { limit: APPROVALS_LIMIT })}</p>
      )}

      {selectedIds.length > 0 && (
        <BatchBar
          count={selectedIds.length}
          busy={busy}
          onApprove={() => void process(selectedIds, "approve")}
          onReject={() => setConfirmReject(true)}
        />
      )}

      <RejectDialog
        open={confirmReject}
        count={selectedIds.length}
        onOpenChange={setConfirmReject}
        onConfirm={() => {
          setConfirmReject(false);
          void process(selectedIds, "reject");
        }}
      />
    </div>
  );
}

interface ApprovalRowProps {
  entry: TimeEntryViewDto;
  checked: boolean;
  busy: boolean;
  onToggle: (checked: boolean) => void;
  onDecide: (decision: Decision) => void;
}

function ApprovalRow({ entry, checked, busy, onToggle, onDecide }: ApprovalRowProps) {
  const { t } = useTranslation();
  const date = formatDate(entry.date.slice(0, YMD_LENGTH));
  const member = entry.userName ?? entry.userEmail ?? EM_DASH;
  const description = entry.description?.trim() ? entry.description : null;
  return (
    <TableRow className="h-11" data-state={checked ? "selected" : undefined}>
      <TableCell>
        <Checkbox
          aria-label={t("time:approvals.select_entry", { member, date })}
          checked={checked}
          disabled={busy}
          onCheckedChange={onToggle}
        />
      </TableCell>
      <TableCell>
        <p className="text-sm font-semibold text-slate-900">{member}</p>
        {entry.userName && entry.userEmail && <p className="text-xs text-slate-500">{entry.userEmail}</p>}
      </TableCell>
      <TableCell className="tabular-nums">{date}</TableCell>
      <TableCell>
        <p className="text-sm font-semibold text-slate-900">{entry.projectTitle}</p>
        <p className="text-xs text-slate-500">{entry.taskTitle ?? t("time:grid.no_task")}</p>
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
      <TableCell>{entry.billable ? t("time:entries.yes") : t("time:entries.no")}</TableCell>
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            className={ACTION_BUTTON_CLASS}
            aria-label={t("time:approvals.approve_entry", { member, date })}
            disabled={busy}
            onClick={() => onDecide("approve")}
          >
            <Check className="h-4 w-4" />
            {t("time:approvals.approve")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={ACTION_BUTTON_CLASS}
            aria-label={t("time:approvals.reject_entry", { member, date })}
            disabled={busy}
            onClick={() => onDecide("reject")}
          >
            <X className="h-4 w-4" />
            {t("time:approvals.reject")}
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

interface BatchBarProps {
  count: number;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
}

function BatchBar({ count, busy, onApprove, onReject }: BatchBarProps) {
  const { t } = useTranslation();
  return (
    <div
      className="sticky bottom-0 flex items-center justify-between border-t border-slate-200 bg-white px-4 py-2"
      aria-busy={busy}
    >
      <p className="text-sm text-slate-700">{t("time:approvals.selected", { count })}</p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={busy} onClick={onReject}>
          {t("time:approvals.reject_selection")}
        </Button>
        <Button disabled={busy} onClick={onApprove}>
          {t("time:approvals.approve_selection")}
        </Button>
      </div>
    </div>
  );
}

interface RejectDialogProps {
  open: boolean;
  count: number;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

function RejectDialog({ open, count, onOpenChange, onConfirm }: RejectDialogProps) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("time:approvals.reject_title", { count })}</AlertDialogTitle>
          <AlertDialogDescription>{t("time:approvals.reject_body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline">{t("time:approvals.keep_pending")}</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              className="bg-red-600 text-white hover:bg-red-600/90"
              onClick={(e) => {
                e.preventDefault();
                onConfirm();
              }}
            >
              {t("time:approvals.reject_selection")}
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EmptyState() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center gap-2 py-12 text-center">
      <Check className="h-10 w-10 text-slate-300" />
      <p className="text-sm font-semibold text-slate-900">{t("time:approvals.empty_title")}</p>
      <p className="text-sm text-slate-500">{t("time:approvals.empty_body")}</p>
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
