// Calculs de marge et d'occupation (D-05, D-06, D-12, D-13) — decimal.js uniquement, jamais de float.
// Number() n'est autorisé que sur des entiers de minutes.
import Decimal from "decimal.js";
import type { ProjectProfitabilityDto } from "@kessel/shared";

const AMOUNT_DECIMALS = 2;
const PCT_DECIMALS = 1;
const PERCENT = 100;
const MINUTES_PER_HOUR = 60;
const DAYS_PER_WEEK = 7;

type MarginFields = Pick<
  ProjectProfitabilityDto,
  "cost" | "marginPlanned" | "marginPlannedPct" | "marginRealized" | "marginRealizedPct"
>;

export interface MarginInput {
  budgeted: string | null;
  invoiced: string;
  cost: string;
  minutes: number;
  uncostedMinutes: number;
}

export interface OccupancyInput {
  weeklyCapacityHours: string;
  windowDays: number;
  billableMinutes: number;
  totalMinutes: number;
}

export interface OccupancyRates {
  capacityHours: string | null;
  billableRatePct: string | null;
  totalRatePct: string | null;
}

/** Pourcentage de `value` sur `base`, null si la base est absente ou <= 0 (jamais un faux 0 %). */
function percentOf(value: Decimal, base: Decimal | null): string | null {
  if (base === null || base.lte(0)) return null;
  return value.div(base).times(PERCENT).toDecimalPlaces(PCT_DECIMALS, Decimal.ROUND_HALF_UP).toFixed(PCT_DECIMALS);
}

/**
 * Marges prévue (budget - coût) et réalisée (facturé - coût).
 * Dès qu'un temps n'a pas de coût interne, coût et marges sont null : jamais un 0 fictif (D-06).
 * Un projet sans aucune saisie de temps (minutes = 0) n'a pas de coût connu : mêmes null, jamais une marge
 * réalisée de 100 % fictive.
 */
export function computeMargins(row: MarginInput): MarginFields {
  if (row.uncostedMinutes > 0 || row.minutes === 0) {
    return { cost: null, marginPlanned: null, marginPlannedPct: null, marginRealized: null, marginRealizedPct: null };
  }

  const cost = new Decimal(row.cost);
  const budgeted = row.budgeted === null ? null : new Decimal(row.budgeted);
  const invoiced = new Decimal(row.invoiced);

  const planned = budgeted === null ? null : budgeted.minus(cost);
  const realized = invoiced.minus(cost);

  return {
    cost: cost.toFixed(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP),
    marginPlanned: planned === null ? null : planned.toFixed(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP),
    marginPlannedPct: planned === null ? null : percentOf(planned, budgeted),
    marginRealized: realized.toFixed(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP),
    marginRealizedPct: percentOf(realized, invoiced),
  };
}

/**
 * Taux d'occupation = heures / (capacité hebdo x jours / 7), non plafonné.
 * La capacité non arrondie sert au ratio ; seule la sortie est arrondie à 2 décimales.
 */
export function occupancyRates(input: OccupancyInput): OccupancyRates {
  const weekly = new Decimal(input.weeklyCapacityHours);
  if (weekly.lte(0) || input.windowDays <= 0) {
    return { capacityHours: null, billableRatePct: null, totalRatePct: null };
  }

  const capacity = weekly.times(input.windowDays).div(DAYS_PER_WEEK);
  const rate = (minutes: number): string =>
    new Decimal(minutes)
      .div(MINUTES_PER_HOUR)
      .div(capacity)
      .times(PERCENT)
      .toDecimalPlaces(PCT_DECIMALS, Decimal.ROUND_HALF_UP)
      .toFixed(PCT_DECIMALS);

  return {
    capacityHours: capacity.toFixed(AMOUNT_DECIMALS, Decimal.ROUND_HALF_UP),
    billableRatePct: rate(input.billableMinutes),
    totalRatePct: rate(input.totalMinutes),
  };
}
