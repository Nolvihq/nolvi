// @kessel/shared/contracts/time-grid — Saisie de durée et semaine calendaire (Phase 5 v1.2, TIME-02/05).
//
// SOURCE DE VÉRITÉ UNIQUE : parse/format de durée (D-09) et bornes de semaine utilisés par l'api ET le web.
// TypeScript PUR, AUCUN import de framework, aucune librairie de dates (arithmétique UTC sur dates calendaires).

import { addDays, formatYmd, parseValidYmd, type Ymd } from "./profitability";

export const MINUTES_PER_HOUR = 60;
export const MAX_ENTRY_MINUTES = 1440;
export const MIN_ENTRY_MINUTES = 1;
export const DAYS_PER_WEEK = 7;

const MS_PER_DAY = 86_400_000;
const ISO_THURSDAY_OFFSET = 3;

// Regex ancrées, quantificateurs bornés, sans répétition imbriquée (pas de ReDoS).
const HM_PATTERN = /^(\d{1,3}):([0-5]\d)$/;
const H_M_PATTERN = /^(\d{1,3})\s*h\s*(?:([0-5]?\d)\s*m?)?$/i;
const MIN_PATTERN = /^(\d{1,4})\s*m(?:in)?$/i;
const DEC_PATTERN = /^(\d{1,3})(?:[.,](\d{1,2}))?$/;

/**
 * Convertit une saisie libre en minutes : "1:30", "1h30", "1h30m", "45m", "45min", "1,5", "1.5".
 * Un nombre seul est une durée en heures ("2" = 120). Renvoie null si la saisie est invalide.
 */
export function parseDuration(input: string): number | null {
  const text = input.trim();

  const hm = HM_PATTERN.exec(text);
  if (hm) return Number(hm[1]) * MINUTES_PER_HOUR + Number(hm[2]);

  const hMin = H_M_PATTERN.exec(text);
  if (hMin) return Number(hMin[1]) * MINUTES_PER_HOUR + Number(hMin[2] ?? 0);

  const min = MIN_PATTERN.exec(text);
  if (min) return Number(min[1]);

  const dec = DEC_PATTERN.exec(text);
  if (dec) {
    const hours = Number(`${dec[1]}.${dec[2] ?? "0"}`);
    return Math.round(hours * MINUTES_PER_HOUR);
  }

  return null;
}

/** Formate des minutes en "H:MM" (90 -> "1:30"). */
export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / MINUTES_PER_HOUR);
  const m = minutes % MINUTES_PER_HOUR;
  return `${h}:${String(m).padStart(2, "0")}`;
}

export type MinutesCheck = "ok" | "min" | "max";

/** Vérifie la borne d'une saisie : 1 <= minutes <= 1440. */
export function validateMinutes(m: number): MinutesCheck {
  if (m < MIN_ENTRY_MINUTES) return "min";
  if (m > MAX_ENTRY_MINUTES) return "max";
  return "ok";
}

export interface WeekBounds {
  from: string;
  to: string;
  days: string[];
}

function mustParseYmd(ymd: string): Ymd {
  const parts = parseValidYmd(ymd);
  if (parts === null) throw new RangeError("Date invalide");
  return parts;
}

/** Dimanche = 0 en JS ; renvoie le décalage depuis le lundi (lundi = 0 .. dimanche = 6). */
function daysSinceMonday(parts: Ymd): number {
  const dow = new Date(Date.UTC(parts.y, parts.m - 1, parts.d)).getUTCDay();
  return (dow + DAYS_PER_WEEK - 1) % DAYS_PER_WEEK;
}

/** Semaine calendaire lundi..dimanche contenant la date. Jette RangeError si la date est invalide. */
export function weekBounds(ymd: string): WeekBounds {
  const parts = mustParseYmd(ymd);
  const monday = addDays(parts, -daysSinceMonday(parts));
  const days = Array.from({ length: DAYS_PER_WEEK }, (_, i) => formatYmd(addDays(monday, i)));
  return { from: days[0], to: days[DAYS_PER_WEEK - 1], days };
}

/** Décale un lundi (YYYY-MM-DD) de `weeks` semaines. */
export function shiftWeek(mondayYmd: string, weeks: number): string {
  return formatYmd(addDays(mustParseYmd(mondayYmd), weeks * DAYS_PER_WEEK));
}

/** Numéro de semaine ISO 8601 (règle du jeudi). */
export function isoWeekNumber(ymd: string): number {
  const parts = mustParseYmd(ymd);
  const thursday = addDays(parts, ISO_THURSDAY_OFFSET - daysSinceMonday(parts));
  const dayOfYear =
    (Date.UTC(thursday.y, thursday.m - 1, thursday.d) - Date.UTC(thursday.y, 0, 1)) / MS_PER_DAY + 1;
  return Math.ceil(dayOfYear / DAYS_PER_WEEK);
}
