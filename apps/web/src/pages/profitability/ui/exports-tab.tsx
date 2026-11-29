import { useEffect } from "react";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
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
  const { t } = useTranslation();
  return (
    <div>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <ExportCard
          kind="invoices"
          title={t("profitability:exports.invoices_title")}
          description={t("profitability:exports.invoices_description")}
          buttonLabel={t("profitability:exports.invoices_button")}
          window={window}
          onForbidden={onForbidden}
        />
        <ExportCard
          kind="time-entries"
          title={t("profitability:exports.time_title")}
          description={t("profitability:exports.time_description")}
          buttonLabel={t("profitability:exports.time_button")}
          window={window}
          onForbidden={onForbidden}
        />
      </div>
      <p className="mt-4 text-xs text-slate-500">{t("profitability:exports.format_note")}</p>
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
  const { t } = useTranslation();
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
          {t("profitability:period.range", { from: formatDateFr(window.from), to: formatDateFr(window.to) })}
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
        {isPending ? t("profitability:exports.preparing") : buttonLabel}
      </Button>
    </div>
  );
}
