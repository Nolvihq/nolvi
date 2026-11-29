// Parsing de la fenêtre d'analyse (D-17) : règles partagées avec le web via @kessel/shared,
// ici seulement le mapping vers des erreurs HTTP 400 et l'application du défaut.
import { BadRequestException } from "@nestjs/common";
import {
  PeriodShortcut,
  resolvePeriodShortcut,
  validateWindow,
  type DateWindow,
  type WindowValidation,
} from "@kessel/shared";

const MS_PER_DAY = 86_400_000;
const MONTH_LENGTH = 7; // "YYYY-MM"

const INVALID_PERIOD_MESSAGE = "Période invalide : dates attendues au format AAAA-MM-JJ.";
const INVERTED_MESSAGE = "La date de fin doit suivre la date de début.";
const TOO_LONG_MESSAGE = "La période ne peut pas dépasser 12 mois.";

type WindowFailure = Extract<WindowValidation, { ok: false }>;

// Chaque refus garde son message français et porte sa clé de catalogue (I18N-01).
function refusalFor(reason: WindowFailure["reason"]): { message: string; i18nKey: string } {
  switch (reason) {
    case "inverted":
      return { message: INVERTED_MESSAGE, i18nKey: "api.profitability.window_inverted" };
    case "tooLong":
      return { message: TOO_LONG_MESSAGE, i18nKey: "api.profitability.window_too_long" };
    case "invalid":
    case "partial":
      return { message: INVALID_PERIOD_MESSAGE, i18nKey: "api.profitability.window_invalid" };
  }
}

function utcMs(ymd: string): number {
  return Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10)));
}

/** Nombre de jours calendaires entre deux dates YYYY-MM-DD, bornes incluses. */
export function windowDays(from: string, to: string): number {
  return Math.round((utcMs(to) - utcMs(from)) / MS_PER_DAY) + 1;
}

/** Fenêtre validée ; aucune date fournie = 90 derniers jours à Paris. Lève 400 sinon. */
export function parseWindow(
  from: string | undefined,
  to: string | undefined,
  now: Date,
): DateWindow & { days: number } {
  const check = validateWindow(from, to);
  if (!check.ok) throw new BadRequestException(refusalFor(check.reason));

  const window: DateWindow =
    from === undefined || to === undefined
      ? resolvePeriodShortcut(PeriodShortcut.LAST_90, now)
      : { from, to };
  return { ...window, days: windowDays(window.from, window.to) };
}

/** Un mois (YYYY-MM) est partiel s'il est tronqué par le début ou la fin de la fenêtre. */
export function isPartialMonth(month: string, from: string, to: string): boolean {
  if (month === from.slice(0, MONTH_LENGTH) && from.slice(8, 10) !== "01") return true;
  if (month === to.slice(0, MONTH_LENGTH)) {
    const year = Number(to.slice(0, 4));
    const monthIndex = Number(to.slice(5, 7));
    const lastDay = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
    return Number(to.slice(8, 10)) !== lastDay;
  }
  return false;
}
