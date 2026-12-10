// Lecture d'une date de relevé en jour calendaire YYYY-MM-DD. Motifs explicites uniquement : les analyseurs de dates
// de JavaScript dépendent de la locale et du fuseau, et un relevé est toujours en ordre français pour les barres.

const MIN_YEAR = 1900;
const MONTHS_PER_YEAR = 12;
const TWO_DIGIT_YEAR_BASE = 2000;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Assemble un jour valide (mois et jour contrôlés, 29 février compris) ou retourne null. */
function buildDay(year: number, month: number, day: number): string | null {
  if (year < MIN_YEAR || month < 1 || month > MONTHS_PER_YEAR || day < 1) return null;
  const monthDays = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1];
  if (day > monthDays) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Date seule, éventuellement suivie d'un espace ou d'un « T » puis d'une heure ignorée.
const DATE_WITH_OPTIONAL_TIME = /^([0-9./-]+)(?:[ T].*)?$/;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DAY = /^(\d{4})(\d{2})(\d{2})$/;
const FRENCH_DAY = /^(\d{2})[/.-](\d{2})[/.-](\d{4})$/;
const FRENCH_SHORT_DAY = /^(\d{2})\/(\d{2})\/(\d{2})$/;

/**
 * Lit `DD/MM/YYYY`, `DD-MM-YYYY`, `DD.MM.YYYY`, `YYYY-MM-DD`, `YYYYMMDD` ou `DD/MM/YY`, avec ou sans heure.
 * Retourne `YYYY-MM-DD`, ou null si le texte n'est pas une date valide.
 */
export function parseBankDate(raw: string): string | null {
  const head = DATE_WITH_OPTIONAL_TIME.exec(raw.trim());
  if (head === null) return null;
  const token = head[1] ?? "";

  const iso = ISO_DAY.exec(token) ?? COMPACT_DAY.exec(token);
  if (iso !== null) return buildDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  const french = FRENCH_DAY.exec(token);
  if (french !== null) return buildDay(Number(french[3]), Number(french[2]), Number(french[1]));

  const short = FRENCH_SHORT_DAY.exec(token);
  if (short !== null) return buildDay(TWO_DIGIT_YEAR_BASE + Number(short[3]), Number(short[2]), Number(short[1]));

  return null;
}

/** Le plus récent de deux jours YYYY-MM-DD (comparaison lexicographique, valable pour ce format). */
export function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}
