import {
  PeriodShortcut,
  resolvePeriodShortcut,
  validateWindow,
  type DateWindow,
} from "@nolvi/shared";
import { useTranslation } from "react-i18next";
import { i18n } from "@/shared/i18n";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { formatDateFr } from "@/entities/profitability/model";

// Contrôle de période partagé par CA, Équipe et Exports (04-UI-SPEC Surface 1, D-17). Les fenêtres
// sont résolues par `resolvePeriodShortcut` / `validateWindow` de @nolvi/shared (fuseau Europe/Paris) :
// aucune arithmétique de dates locale ici. Fenêtre invalide => `window: null`, aucune requête émise.

export const CUSTOM_PERIOD = "custom";

export type PeriodValue = PeriodShortcut | typeof CUSTOM_PERIOD;

export const PERIOD_VALUES: readonly PeriodValue[] = [
  PeriodShortcut.LAST_90,
  PeriodShortcut.PREV_MONTH,
  PeriodShortcut.PREV_QUARTER,
  PeriodShortcut.YTD,
  CUSTOM_PERIOD,
];

export const DEFAULT_PERIOD: PeriodValue = PeriodShortcut.LAST_90;

// Libellés en getters : la langue est lue à chaque lecture, jamais à l'import.
const PERIOD_LABELS: Record<PeriodValue, string> = {
  get [PeriodShortcut.LAST_90]() {
    return i18n.t("profitability:period.last_90");
  },
  get [PeriodShortcut.PREV_MONTH]() {
    return i18n.t("profitability:period.prev_month");
  },
  get [PeriodShortcut.PREV_QUARTER]() {
    return i18n.t("profitability:period.prev_quarter");
  },
  get [PeriodShortcut.YTD]() {
    return i18n.t("profitability:period.ytd");
  },
  get [CUSTOM_PERIOD]() {
    return i18n.t("profitability:period.custom");
  },
};

export interface PageWindow {
  window: DateWindow | null;
  error: string | null;
}

export function isPeriodValue(value: string | null): value is PeriodValue {
  return value !== null && (PERIOD_VALUES as readonly string[]).includes(value);
}

export function resolvePageWindow(
  period: PeriodValue,
  from: string | undefined,
  to: string | undefined,
  now: Date,
): PageWindow {
  if (period !== CUSTOM_PERIOD) {
    return { window: resolvePeriodShortcut(period, now), error: null };
  }
  // Saisie en cours (une date manquante ou invalide) : pas de requête, pas de message.
  if (!from || !to) return { window: null, error: null };
  const validation = validateWindow(from, to);
  if (validation.ok) return { window: { from, to }, error: null };
  if (validation.reason === "tooLong") return { window: null, error: i18n.t("profitability:period.too_long") };
  if (validation.reason === "inverted") return { window: null, error: i18n.t("profitability:period.inverted") };
  return { window: null, error: null };
}

// Une saisie de date n'envoie que le champ modifié, sans la période : la page fusionne avec le dernier
// état écrit.
export interface PeriodChange {
  period: PeriodValue;
  from?: string;
  to?: string;
}

interface PeriodControlProps {
  period: PeriodValue;
  from?: string;
  to?: string;
  onChange: (next: Partial<PeriodChange>) => void;
  resolved: PageWindow;
}

export function PeriodControl({ period, from, to, onChange, resolved }: PeriodControlProps) {
  const { t } = useTranslation();
  const isCustom = period === CUSTOM_PERIOD;

  const handlePeriodChange = (value: string) => {
    if (!isPeriodValue(value)) return;
    if (value === CUSTOM_PERIOD) {
      // Pré-remplit les dates avec la fenêtre courante pour partir d'une période valide.
      onChange({ period: value, from: resolved.window?.from ?? from, to: resolved.window?.to ?? to });
    } else {
      onChange({ period: value });
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-end gap-2">
        <Select value={period} onValueChange={handlePeriodChange}>
          <SelectTrigger className="w-56" aria-label={t("profitability:period.aria_label")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIOD_VALUES.map((value) => (
              <SelectItem key={value} value={value}>
                {PERIOD_LABELS[value]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {isCustom ? (
          <>
            <div className="flex items-center gap-2">
              <Label htmlFor="profitability-from">{t("profitability:period.from")}</Label>
              <Input
                id="profitability-from"
                type="date"
                className="w-40"
                value={from ?? ""}
                onChange={(e) => onChange({ from: e.target.value })}
              />
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="profitability-to">{t("profitability:period.to")}</Label>
              <Input
                id="profitability-to"
                type="date"
                className="w-40"
                value={to ?? ""}
                onChange={(e) => onChange({ to: e.target.value })}
              />
            </div>
          </>
        ) : null}
      </div>
      {resolved.error ? (
        <p role="alert" className="text-xs text-red-600">
          {resolved.error}
        </p>
      ) : resolved.window ? (
        <p className="text-xs text-slate-500">
          {t("profitability:period.range", {
            from: formatDateFr(resolved.window.from),
            to: formatDateFr(resolved.window.to),
          })}
        </p>
      ) : null}
    </div>
  );
}
