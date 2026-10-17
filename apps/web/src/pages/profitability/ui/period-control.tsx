import {
  PeriodShortcut,
  resolvePeriodShortcut,
  validateWindow,
  type DateWindow,
} from "@kessel/shared";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { formatDateFr } from "@/entities/profitability/model";

// Contrôle de période partagé par CA, Équipe et Exports (04-UI-SPEC Surface 1, D-17). Les fenêtres
// sont résolues par `resolvePeriodShortcut` / `validateWindow` de @kessel/shared (fuseau Europe/Paris) :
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

const PERIOD_LABELS: Record<PeriodValue, string> = {
  [PeriodShortcut.LAST_90]: "90 derniers jours",
  [PeriodShortcut.PREV_MONTH]: "Mois précédent",
  [PeriodShortcut.PREV_QUARTER]: "Trimestre précédent",
  [PeriodShortcut.YTD]: "Année en cours",
  [CUSTOM_PERIOD]: "Personnalisée…",
};

const TOO_LONG_MESSAGE = "La période ne peut pas dépasser 12 mois.";
const INVERTED_MESSAGE = "La date de fin doit suivre la date de début.";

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
  if (validation.reason === "tooLong") return { window: null, error: TOO_LONG_MESSAGE };
  if (validation.reason === "inverted") return { window: null, error: INVERTED_MESSAGE };
  return { window: null, error: null };
}

export interface PeriodChange {
  period: PeriodValue;
  from?: string;
  to?: string;
}

interface PeriodControlProps {
  period: PeriodValue;
  from?: string;
  to?: string;
  onChange: (next: PeriodChange) => void;
  resolved: PageWindow;
}

export function PeriodControl({ period, from, to, onChange, resolved }: PeriodControlProps) {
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
          <SelectTrigger className="w-56" aria-label="Période">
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
              <Label htmlFor="profitability-from">Du</Label>
              <Input
                id="profitability-from"
                type="date"
                className="w-40"
                value={from ?? ""}
                onChange={(e) => onChange({ period, from: e.target.value, to })}
              />
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="profitability-to">Au</Label>
              <Input
                id="profitability-to"
                type="date"
                className="w-40"
                value={to ?? ""}
                onChange={(e) => onChange({ period, from, to: e.target.value })}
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
          Du {formatDateFr(resolved.window.from)} au {formatDateFr(resolved.window.to)}
        </p>
      ) : null}
    </div>
  );
}
