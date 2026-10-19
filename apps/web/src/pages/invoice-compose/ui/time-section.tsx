import { useEffect, useState } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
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
import { EM_DASH, formatEur } from "@/shared/lib/format-eur";
import { useIsOwner } from "@/shared/lib/use-is-owner";
import { useBillableTime } from "@/entities/invoice/api";
import { countZeroAmountEntries, isZeroAmount, sumMinutes } from "@/entities/invoice/compose";
import { formatDateFr } from "@/entities/profitability/model";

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

const ZERO_RATE_LABEL = "Taux horaire non défini";
const SET_RATE_LINK_LABEL = "Définir le taux dans le projet";
const SET_RATE_OWNER_ONLY = "À définir par le propriétaire de l'organisation.";

function pluralSaisies(count: number): string {
  return `${count} ${count === 1 ? "saisie sélectionnée" : "saisies sélectionnées"}`;
}

function zeroAmountBanner(count: number): string {
  return `${count} ${count === 1 ? "saisie sélectionnée" : "saisies sélectionnées"} à 0 € : taux horaire non défini.`;
}

export function TimeSection({
  projectId,
  included,
  onIncludedChange,
  selectedIds,
  onSelectedChange,
}: TimeSectionProps) {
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
            aria-label="Inclure le temps approuvé"
            checked={included}
            onCheckedChange={onIncludedChange}
          />
          <h2 className="text-base font-semibold text-slate-900">Temps approuvé</h2>
        </div>
        <p className="text-xs text-slate-500">{entries.length} disponible(s)</p>
      </div>

      {included && (
        <div className="mt-3">
          <p className="text-xs text-slate-500">
            Saisies approuvées et pas encore facturées. Toutes sont cochées par défaut.
          </p>

          <div className="my-3 flex flex-wrap items-end gap-2">
            <div className="flex w-40 flex-col">
              <Label htmlFor="compose-time-from" className="mb-1.5">
                Du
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
                Au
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
                Réinitialiser
              </Button>
            )}
          </div>

          <TableContainer>
            {isPending ? (
              <LoadingState />
            ) : isError ? (
              <PageError
                onRetry={() => refetch()}
                heading="Impossible de charger les éléments à facturer."
                retryLabel="Réessayer le chargement"
              />
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-12 text-center">
                <p className="text-sm font-semibold text-slate-900">Aucun temps à facturer</p>
                <p className="text-sm text-slate-500">Les saisies doivent être approuvées pour apparaître ici.</p>
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        aria-label="Tout sélectionner"
                        checked={allSelected}
                        onCheckedChange={toggleAll}
                      />
                    </TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Membre</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead className="text-right">Durée</TableHead>
                    <TableHead className="text-right">Montant HT</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => {
                    const date = formatDateFr(entry.date.slice(0, YMD_LENGTH));
                    const member = entry.userName ?? EM_DASH;
                    return (
                      <TableRow key={entry.id} className="h-11" data-state={selected.has(entry.id) ? "selected" : undefined}>
                        <TableCell>
                          <Checkbox
                            aria-label={`Sélectionner la saisie de ${member} du ${date}`}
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
                              <AlertTriangle className="h-4 w-4" role="img" aria-label={ZERO_RATE_LABEL} />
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
              <span>{zeroAmountBanner(zeroCount)}</span>
              {isOwner ? (
                <Link
                  to={`/projects/${projectId}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold underline"
                >
                  {SET_RATE_LINK_LABEL}
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                </Link>
              ) : (
                <span>{SET_RATE_OWNER_ONLY}</span>
              )}
            </div>
          )}

          {entries.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {pluralSaisies(chosen.length)} · {formatDuration(sumMinutes(chosen))}
            </p>
          )}
          {isTruncated && (
            <p role="status" className="mt-2 text-xs font-medium text-amber-700">
              Liste tronquée : seules les {entries.length} premières saisies sont affichées. Restreignez la période pour voir les autres.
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
