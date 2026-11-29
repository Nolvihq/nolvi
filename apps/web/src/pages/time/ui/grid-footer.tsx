import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { formatDuration } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import type { WeekSummary } from "@/entities/time-entry/model";

// Pied de grille (Surface 4) : ajout de ligne, note des brouillons, bandeau des saisies rejetées (A-07) et
// soumission de la semaine (fournie par l'appelant). Les contrôles d'écriture sont masqués en lecture seule (membre consulté, viewer).

interface GridFooterProps {
  summary: WeekSummary;
  submitAction: ReactNode;
  locked: boolean;
  addDisabled: boolean;
  onAddRow: () => void;
}

export function GridFooter({ summary, submitAction, locked, addDisabled, onAddRow }: GridFooterProps) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 flex items-center justify-between gap-4">
      <div className="flex-1">
        {!locked && (
          <Button variant="ghost" size="sm" disabled={addDisabled} onClick={onAddRow}>
            <Plus className="mr-1 h-4 w-4" />
            {t("time:grid.add_row")}
          </Button>
        )}
      </div>
      <div className="flex flex-col items-center gap-1">
        <p className="text-xs text-slate-500">{t("time:footer.draft_note", { count: summary.draftCount, duration: formatDuration(summary.draftMinutes) })}</p>
        {summary.rejectedCount > 0 && (
          <p className="rounded-md bg-amber-50 px-3 py-1 text-xs text-amber-700">
            {t("time:footer.rejected", { count: summary.rejectedCount })}
          </p>
        )}
      </div>
      <div className="flex flex-1 justify-end">
        {!locked && submitAction}
      </div>
    </div>
  );
}
