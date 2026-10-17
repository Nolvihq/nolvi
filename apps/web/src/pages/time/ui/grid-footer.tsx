import type { ReactNode } from "react";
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

function draftNote(summary: WeekSummary): string {
  const { draftCount, draftMinutes } = summary;
  const noun = draftCount > 1 ? "saisies" : "saisie";
  return `${draftCount} ${noun} en brouillon cette semaine · ${formatDuration(draftMinutes)}`;
}

function rejectedBanner(rejectedCount: number): string {
  if (rejectedCount === 1) {
    return "1 saisie rejetée cette semaine. Modifiez-la pour la repasser en brouillon, puis soumettez-la à nouveau.";
  }
  return `${rejectedCount} saisies rejetées cette semaine. Modifiez-les pour les repasser en brouillon, puis soumettez à nouveau.`;
}

export function GridFooter({ summary, submitAction, locked, addDisabled, onAddRow }: GridFooterProps) {
  return (
    <div className="mt-3 flex items-center justify-between gap-4">
      <div className="flex-1">
        {!locked && (
          <Button variant="ghost" size="sm" disabled={addDisabled} onClick={onAddRow}>
            <Plus className="mr-1 h-4 w-4" />
            Ajouter une ligne
          </Button>
        )}
      </div>
      <div className="flex flex-col items-center gap-1">
        <p className="text-xs text-slate-500">{draftNote(summary)}</p>
        {summary.rejectedCount > 0 && (
          <p className="rounded-md bg-amber-50 px-3 py-1 text-xs text-amber-700">
            {rejectedBanner(summary.rejectedCount)}
          </p>
        )}
      </div>
      <div className="flex flex-1 justify-end">
        {!locked && submitAction}
      </div>
    </div>
  );
}
