import { useEffect } from "react";
import { Download } from "lucide-react";
import type { DateWindow } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { formatDateFr } from "@/entities/profitability/model";
import { useCsvDownload, type CsvKind } from "../lib/use-csv-download";

// Onglet Exports (PROFIT-04, 04-UI-SPEC Surface 5) : deux cartes, un bouton primaire chacune, période
// partagée du PeriodControl. Une instance de hook par carte : pending indépendant. Période invalide
// (window null) : boutons désactivés. 403 remonté à la page via useEffect uniquement.

interface ExportsTabProps {
  window: DateWindow | null;
  onForbidden: () => void;
}

export function ExportsTab({ window, onForbidden }: ExportsTabProps) {
  return (
    <div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <ExportCard
          kind="invoices"
          title="Factures"
          description="Factures émises et payées, avoirs en montants négatifs. Brouillons exclus. Filtré sur la date d'émission."
          buttonLabel="Télécharger les factures"
          window={window}
          onForbidden={onForbidden}
        />
        <ExportCard
          kind="time-entries"
          title="Temps"
          description="Temps saisi hors saisies rejetées, avec membre et montant au taux facturé. Le coût interne n'est jamais inclus."
          buttonLabel="Télécharger le temps"
          window={window}
          onForbidden={onForbidden}
        />
      </div>
      <p className="mt-4 text-xs text-slate-500">
        Format Excel FR : séparateur point-virgule, virgule décimale, dates JJ/MM/AAAA, encodage UTF-8.
      </p>
    </div>
  );
}

interface ExportCardProps extends ExportsTabProps {
  kind: CsvKind;
  title: string;
  description: string;
  buttonLabel: string;
}

function ExportCard({ kind, title, description, buttonLabel, window, onForbidden }: ExportCardProps) {
  const { download, isPending, forbidden } = useCsvDownload(kind);

  useEffect(() => {
    if (forbidden) onForbidden();
  }, [forbidden, onForbidden]);

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      <p className="text-sm text-slate-500">{description}</p>
      {window !== null && (
        <p className="text-xs text-slate-500">
          Du {formatDateFr(window.from)} au {formatDateFr(window.to)}
        </p>
      )}
      <Button
        className="w-fit"
        disabled={window === null || isPending}
        aria-busy={isPending}
        onClick={() => {
          if (window !== null) void download(window);
        }}
      >
        <Download className="h-4 w-4" />
        {isPending ? "Préparation…" : buttonLabel}
      </Button>
    </div>
  );
}
