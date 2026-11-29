import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { formatDuration } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { PageError } from "@/shared/ui/page-states";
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
import { EM_DASH, formatDate, formatEur } from "@/shared/lib/format";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useBillableTime } from "@/entities/invoice/api";
import { countZeroAmountEntries, isZeroAmount, sumMinutes } from "@/entities/invoice/compose";

// Section « Temps approuvé » : saisies APPROVED non facturées du projet, saisie par saisie (D-03).
// Toutes cochées à chaque nouveau jeu de données ; le montant HT vient de l'API, jamais recalculé.

const SKELETON_ROWS = 4;
const YMD_LENGTH = 10;

interface TimeSectionProps {
  projectId: string;
  included: boolean;
  onIncludedChange: (included: boolean) => void;
  selectedIds: readonly string[];
  onSelectedChange: (ids: string[]) => void;
}

export function TimeSection({
  projectId,
  included,
  onIncludedChange,
  selectedIds,
  onSelectedChange,
}: TimeSectionProps) {
  const { t } = useTranslation();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const { isOwner } = useIsOwner();
  const { data, isPending, isError, refetch } = useBillableTime(projectId, {
    from: from || null,
    to: to || null,
  });
  const entries = data?.items ?? [];
  const isTruncated = data?.truncated === true;

  // Nouveau jeu de données (premier chargement, changement de période) : tout est coché (D-03).
  useEffect(() => {
    if (data) onSelectedChange(data.items.map((entry) => entry.id));
    // `onSelectedChange` est un setter d'état stable du parent.
  }, [data]);

  const selected = new Set(selectedIds);
  const chosen = entries.filter((entry) => selected.has(entry.id));
  const allSelected = entries.length > 0 && chosen.length === entries.length;
  const zeroCount = countZeroAmountEntries(chosen);

  const toggle = (id: string, checked: boolean) => {
    onSelectedChange(
      checked ? [...selectedIds, id] : selectedIds.filter((selectedId) => selectedId !== id),
    );
  };

  const toggleAll = (checked: boolean) => {
    onSelectedChange(checked ? entries.map((entry) => entry.id) : []);
  };

  return (
    <section className={`mb-6 rounded-lg border border-slate-200 bg-white p-4${included ? "" : " opacity-60"}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Checkbox
            aria-label={t("invoice-compose:time.include_aria")}
            checked={included}
            onCheckedChange={onIncludedChange}
          />
          <h2 className="text-base font-semibold text-slate-900">{t("invoice-compose:time.title")}</h2>
        </div>
        <p className="text-xs text-slate-500">{t("invoice-compose:time.available", { count: entries.length })}</p>
      </div>

      {included && (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            {t("invoice-compose:time.help")}
          </p>

          <div className="my-3 flex flex-wrap items-end gap-2">
            <div className="flex w-40 flex-col">
              <Label htmlFor="compose-time-from" className="mb-1.5">
                {t("invoice-compose:time.from")}
              </Label>
              <Input
                id="compose-time-from"
                type="date"
                value={from}
                max={to || undefined}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="flex w-40 flex-col">
              <Label htmlFor="compose-time-to" className="mb-1.5">
                {t("invoice-compose:time.to")}
              </Label>
              <Input
                id="compose-time-to"
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            {(from || to) && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setFrom("");
                  setTo("");
                }}
              >
                {t("invoice-compose:time.reset")}
              </Button>
            )}
          </div>

          <TableContainer>
            {isPending ? (
              <LoadingState />
            ) : isError ? (
              <PageError
                onRetry={() => refetch()}
                heading={t("invoice-compose:time.load_error")}
                retryLabel={t("invoice-compose:time.retry_load")}
              />
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-12 text-center">
                <p className="text-sm font-semibold text-slate-900">{t("invoice-compose:time.empty_title")}</p>
                <p className="text-sm text-slate-500">{t("invoice-compose:time.empty_body")}</p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        aria-label={t("invoice-compose:time.select_all")}
                        checked={allSelected}
                        onCheckedChange={toggleAll}
                      />
                    </TableHead>
                    <TableHead>{t("invoice-compose:time.col_date")}</TableHead>
                    <TableHead>{t("invoice-compose:time.col_member")}</TableHead>
                    <TableHead>{t("invoice-compose:time.col_description")}</TableHead>
                    <TableHead className="text-right">{t("invoice-compose:time.col_duration")}</TableHead>
                    <TableHead className="text-right">{t("invoice-compose:time.col_amount")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => {
                    const date = formatDate(entry.date.slice(0, YMD_LENGTH));
                    const member = entry.userName ?? EM_DASH;
                    return (
                      <TableRow key={entry.id} className="h-11" data-state={selected.has(entry.id) ? "selected" : undefined}>
                        <TableCell>
                          <Checkbox
                            aria-label={t("invoice-compose:time.select_entry", { member, date })}
                            checked={selected.has(entry.id)}
                            onCheckedChange={(checked) => toggle(entry.id, checked)}
                          />
                        </TableCell>
                        <TableCell className="tabular-nums">{date}</TableCell>
                        <TableCell>{member}</TableCell>
                        <TableCell>
                          {entry.description?.trim() ? (
                            <p className="max-w-xs truncate">{entry.description}</p>
                          ) : (
                            <span className="text-slate-400">{EM_DASH}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatDuration(entry.durationMinutes)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {isZeroAmount(entry.amountHt) ? (
                            <span className="inline-flex items-center justify-end gap-1 text-amber-700">
                              {formatEur(entry.amountHt)}
                              <AlertTriangle className="h-4 w-4" role="img" aria-label={t("invoice-compose:time.zero_rate")} />
                            </span>
                          ) : (
                            formatEur(entry.amountHt)
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </TableContainer>

          {zeroCount > 0 && (
            <div
              role="status"
              className="mt-2 flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-700"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("invoice-compose:time.zero_banner", { count: zeroCount })}</span>
              {isOwner ? (
                <Link
                  to={`/projects/${projectId}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold underline"
                >
                  {t("invoice-compose:time.set_rate_link")}
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </Link>
              ) : (
                <span>{t("invoice-compose:time.set_rate_owner_only")}</span>
              )}
            </div>
          )}

          {entries.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {t("invoice-compose:time.chosen", { count: chosen.length })} · {formatDuration(sumMinutes(chosen))}
            </p>
          )}
          {isTruncated && (
            <p role="status" className="mt-2 text-xs font-medium text-amber-700">
              {t("invoice-compose:time.truncated", { count: entries.length })}
            </p>
          )}
        </div>
      )}
    </section>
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
