// @kessel/shared/contracts/profitability — Contrats partagés rentabilité, occupation et exports (Phase 4 v1.2).
//
// SOURCE DE VÉRITÉ UNIQUE : DTOs, constantes nommées et règles de période/fenêtre utilisés par l'api ET le web.
// TypeScript PUR, AUCUN import de framework.
// Les montants sont des chaînes décimales à la frontière (jamais de float), les durées des minutes entières.
// costRate est une donnée de salaire : visible du owner uniquement, jamais exportée.

// Fuseau fixe de l'organisation (hypothèse A1 : pas de champ par organisation).
export const ORG_TIMEZONE = "Europe/Paris";

// Capacité hebdomadaire par défaut d'un membre (D-12) et plafond de saisie.
export const DEFAULT_WEEKLY_CAPACITY_HOURS = 35;
export const MAX_WEEKLY_CAPACITY_HOURS = 80;

// Fenêtre d'analyse : 12 mois maximum (D-17), 90 jours par défaut.
export const MAX_WINDOW_MONTHS = 12;
export const DEFAULT_WINDOW_DAYS = 90;

// === Raccourcis de période — enum const-object, pattern DealStatus ===
export const PeriodShortcut = {
  LAST_90: "last90",
  PREV_MONTH: "prevMonth",
  PREV_QUARTER: "prevQuarter",
  YTD: "ytd",
} as const;
export type PeriodShortcut = (typeof PeriodShortcut)[keyof typeof PeriodShortcut];

// Fenêtre inclusive, dates calendaires YYYY-MM-DD.
export interface DateWindow {
  from: string;
  to: string;
}

export type WindowValidation =
  | { ok: true }
  | { ok: false; reason: "invalid" | "partial" | "inverted" | "tooLong" };

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS_PER_QUARTER = 3;
const MONTHS_PER_YEAR = 12;
const LAST90_OFFSET_DAYS = DEFAULT_WINDOW_DAYS - 1;
const MS_PER_DAY = 86_400_000;

export interface Ymd {
  y: number;
  m: number; // 1..12
  d: number;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export function formatYmd({ y, m, d }: Ymd): string {
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
}

function parseYmd(s: string): Ymd {
  return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)), d: Number(s.slice(8, 10)) };
}

/** Parse une date YYYY-MM-DD en vérifiant qu'elle existe réellement (aller-retour Date.UTC). */
export function parseValidYmd(s: string | undefined): Ymd | null {
  if (s === undefined || !YMD_PATTERN.test(s)) return null;
  const parts = parseYmd(s);
  const ts = Date.UTC(parts.y, parts.m - 1, parts.d);
  const back = new Date(ts);
  if (
    back.getUTCFullYear() !== parts.y ||
    back.getUTCMonth() + 1 !== parts.m ||
    back.getUTCDate() !== parts.d
  ) {
    return null;
  }
  return parts;
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(parts: Ymd, days: number): Ymd {
  const back = new Date(Date.UTC(parts.y, parts.m - 1, parts.d) + days * MS_PER_DAY);
  return { y: back.getUTCFullYear(), m: back.getUTCMonth() + 1, d: back.getUTCDate() };
}

/** +n mois, jour clampé à la fin du mois cible (31 janv. + 1 mois = 28/29 févr.). */
function addMonths(parts: Ymd, months: number): Ymd {
  const index = parts.y * MONTHS_PER_YEAR + (parts.m - 1) + months;
  const y = Math.floor(index / MONTHS_PER_YEAR);
  const m = (index % MONTHS_PER_YEAR) + 1;
  return { y, m, d: Math.min(parts.d, lastDayOfMonth(y, m)) };
}

/** Date calendaire du jour à Paris (YYYY-MM-DD) pour l'instant donné. */
export function parisToday(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ORG_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Année civile à Paris pour l'instant donné (PROD-07) : année légale de numérotation des factures,
 * indépendante du fuseau du processus (conteneur en UTC).
 */
export function parisYear(now: Date): number {
  return Number(parisToday(now).slice(0, 4));
}

/** Résout un raccourci de période en fenêtre inclusive, à partir de la date Paris de `now`. */
export function resolvePeriodShortcut(shortcut: PeriodShortcut, now: Date): DateWindow {
  const today = parseYmd(parisToday(now));
  switch (shortcut) {
    case PeriodShortcut.LAST_90:
      return { from: formatYmd(addDays(today, -LAST90_OFFSET_DAYS)), to: formatYmd(today) };
    case PeriodShortcut.PREV_MONTH: {
      const first = addMonths({ ...today, d: 1 }, -1);
      return {
        from: formatYmd(first),
        to: formatYmd({ ...first, d: lastDayOfMonth(first.y, first.m) }),
      };
    }
    case PeriodShortcut.PREV_QUARTER: {
      const quarterStartMonth =
        Math.floor((today.m - 1) / MONTHS_PER_QUARTER) * MONTHS_PER_QUARTER + 1;
      const first = addMonths({ y: today.y, m: quarterStartMonth, d: 1 }, -MONTHS_PER_QUARTER);
      const last = addMonths(first, MONTHS_PER_QUARTER - 1);
      return {
        from: formatYmd(first),
        to: formatYmd({ ...last, d: lastDayOfMonth(last.y, last.m) }),
      };
    }
    case PeriodShortcut.YTD:
      return { from: formatYmd({ y: today.y, m: 1, d: 1 }), to: formatYmd(today) };
  }
}

/**
 * Valide une fenêtre from/to venant d'une query HTTP ou d'un formulaire.
 * Les deux absentes = OK (la fenêtre par défaut s'applique ensuite). Une seule renseignée = partial.
 */
export function validateWindow(from: string | undefined, to: string | undefined): WindowValidation {
  if (from === undefined && to === undefined) return { ok: true };
  if (from === undefined || to === undefined) return { ok: false, reason: "partial" };
  const start = parseValidYmd(from);
  const end = parseValidYmd(to);
  if (start === null || end === null) return { ok: false, reason: "invalid" };
  if (to < from) return { ok: false, reason: "inverted" };
  // Plus tard autorisé : from + 12 mois - 1 jour (fin de mois clampée).
  const latest = formatYmd(addDays(addMonths(start, MAX_WINDOW_MONTHS), -1));
  if (to > latest) return { ok: false, reason: "tooLong" };
  return { ok: true };
}

// === DTOs ===

export interface ProjectProfitabilityDto {
  projectId: string;
  title: string;
  status: string;
  /** Project.budgetSnapshot.total (HT), null si absent. */
  budgeted: string | null;
  minutes: number;
  uncostedMinutes: number;
  /** Coût réel (D-03) ; null dès qu'un temps n'a pas de coût interne (D-06). */
  cost: string | null;
  /** Σ minutes/60 × hourlyRate — valeur facturable, PAS un coût (D-03). */
  timeValue: string;
  /** HT ISSUED/PAID net des avoirs (D-05). */
  invoiced: string;
  marginPlanned: string | null;
  marginPlannedPct: string | null;
  marginRealized: string | null;
  marginRealizedPct: string | null;
}

export interface RevenuePointDto {
  /** YYYY-MM */
  month: string;
  invoiced: string;
  collected: string;
  partial: boolean;
}

export interface RevenueDto {
  from: string;
  to: string;
  points: RevenuePointDto[];
  totals: { invoiced: string; collected: string };
  /**
   * Au moins une facture/un avoir émis, ou une facture encaissée, dans la fenêtre. Distinct des montants :
   * une facture et son avoir du même mois s'annulent (net 0.00) mais l'activité existe.
   */
  hasActivity: boolean;
}

export interface MemberOccupancyDto {
  userId: string;
  name: string;
  email: string;
  weeklyCapacityHours: string;
  isDefaultCapacity: boolean;
  costRate: string | null;
  billableMinutes: number;
  totalMinutes: number;
  capacityHours: string | null;
  billableRatePct: string | null;
  totalRatePct: string | null;
}

export interface OccupancyDto {
  from: string;
  to: string;
  members: MemberOccupancyDto[];
}

export interface MemberProfileInput {
  weeklyCapacityHours: number;
  costRate: number | null;
}

export interface MemberProfileDto {
  userId: string;
  weeklyCapacityHours: string;
  costRate: string | null;
}
