import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isoWeekNumber, shiftWeek, weekBounds } from "@kessel/shared";
import { Button } from "@/shared/ui/button";
import { weekLabel } from "@/entities/time-entry/model";

// Navigation de semaine (05-UI-SPEC Surface 3, A-05/A-08) : lundi -> dimanche, navigation libre.
// Présentationnel : le lundi courant (Europe/Paris) est calculé par la page et passé en prop,
// aucune date n'est lue sur l'horloge locale ici.

interface WeekControlProps {
  monday: string;
  currentMonday: string;
  onChange: (monday: string) => void;
}

export function WeekControl({ monday, currentMonday, onChange }: WeekControlProps) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        className="w-9 px-0"
        aria-label={t("time:week.previous")}
        onClick={() => onChange(shiftWeek(monday, -1))}
      >
        <ChevronLeft className="h-4 w-4" />
      </Button>
      <div className="min-w-56 text-center">
        <p className="text-sm font-semibold text-slate-900">{weekLabel(weekBounds(monday))}</p>
        <p className="text-xs text-slate-500">{t("time:week.number", { number: isoWeekNumber(monday) })}</p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="w-9 px-0"
        aria-label={t("time:week.next")}
        onClick={() => onChange(shiftWeek(monday, 1))}
      >
        <ChevronRight className="h-4 w-4" />
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={monday === currentMonday}
        onClick={() => onChange(currentMonday)}
      >
        {t("time:week.today")}
      </Button>
    </div>
  );
}
