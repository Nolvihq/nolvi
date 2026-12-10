// Lecteur CSV d'un relevé bancaire, sans écran de correspondance de colonnes : le séparateur et la ligne d'en-tête sont
// détectés, les colonnes sont reconnues par le dictionnaire d'alias de `csv-aliases.ts` (profils supposés, voir ce
// fichier). Seuls les crédits sont gardés.
// Politique de ligne : une ligne sans date ni montant (vide, pied de page) est ignorée ; une date sans montant ou un
// montant sans date, un montant ou une date illisibles refusent TOUT le fichier avec le numéro de ligne. Aucun texte
// du fichier n'entre dans un message d'erreur.

import Papa from "papaparse";
import { parseAmountToCents } from "./amount";
import {
  CSV_COLUMN_ALIASES,
  CSV_CREDIT_DIRECTIONS,
  CSV_HEADER_EXCLUSIONS,
  CSV_HEADER_SCAN_ROWS,
  CSV_SKIPPED_STATUSES,
  type CsvColumnRole,
} from "./csv-aliases";
import { maxDay, parseBankDate } from "./date";
import { BankParseError } from "./errors";
import { LABEL_MAX_LENGTH, PAYER_MAX_LENGTH, cleanText } from "./normalize";
import type { ParsedCredit, ParsedStatement } from "./types";

const DELIMITERS = [";", ",", "\t", "|"] as const;
const DEFAULT_DELIMITER = ";";
const DEFAULT_CURRENCY = "EUR";
const BANK_REF_MAX_LENGTH = 100;
const BOM = "﻿";
const CURRENCY_CODE = /^[A-Z]{3}$/;

type Row = readonly string[];

/** Index de colonne par rôle (null si le fichier n'a pas ce rôle) ; plusieurs colonnes peuvent porter le libellé. */
interface ColumnMap {
  date: number;
  amount: number | null;
  credit: number | null;
  debit: number | null;
  direction: number | null;
  bankRef: number | null;
  status: number | null;
  currency: number | null;
  payer: number | null;
  labels: readonly number[];
}

/** Minuscules, sans accents, sans caractère non alphanumérique : `Libellé` donne `libelle`. */
function normalizeHeader(cell: string): string {
  return cell
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function matchesAlias(normalized: string, alias: string): boolean {
  return alias.endsWith("*") ? normalized.startsWith(alias.slice(0, -1)) : normalized === alias;
}

function isExcludedHeader(normalized: string): boolean {
  return CSV_HEADER_EXCLUSIONS.some((word) => normalized.includes(word));
}

/**
 * Choisit le séparateur sur les premières lignes non vides : celui dont le nombre d'occurrences (hors guillemets) est
 * le plus souvent identique d'une ligne à l'autre. En cas d'égalité, l'ordre `;` `,` tabulation `|` décide. La
 * détection automatique de papaparse n'est pas utilisée : la virgule décimale française la trompe.
 */
function detectDelimiter(text: string): string {
  const perLine: number[][] = [];
  let counts = DELIMITERS.map(() => 0);
  let hasContent = false;
  let inQuotes = false;

  const flush = (): void => {
    if (hasContent) perLine.push(counts);
    counts = DELIMITERS.map(() => 0);
    hasContent = false;
  };

  for (const char of text) {
    if (char === '"') {
      inQuotes = !inQuotes;
      hasContent = true;
    } else if (inQuotes) {
      hasContent = true;
    } else if (char === "\n" || char === "\r") {
      flush();
      if (perLine.length >= CSV_HEADER_SCAN_ROWS) break;
    } else {
      const position = DELIMITERS.indexOf(char as (typeof DELIMITERS)[number]);
      if (position >= 0) counts[position] = (counts[position] ?? 0) + 1;
      if (char.trim() !== "") hasContent = true;
    }
  }
  flush();

  let best: string = DEFAULT_DELIMITER;
  let bestSize = 0;
  DELIMITERS.forEach((delimiter, position) => {
    const sizeByCount = new Map<number, number>();
    for (const line of perLine) {
      const count = line[position] ?? 0;
      if (count > 0) sizeByCount.set(count, (sizeByCount.get(count) ?? 0) + 1);
    }
    const size = Math.max(0, ...sizeByCount.values());
    if (size > bestSize) {
      best = delimiter;
      bestSize = size;
    }
  });
  return best;
}

/** Rôles des colonnes d'une ligne d'en-tête, null si ce n'est pas un en-tête (date ET montant ou crédit requis). */
function mapColumns(headerRow: Row): ColumnMap | null {
  const normalized = headerRow.map(normalizeHeader);
  const taken = new Set<number>();

  // Une colonne n'a qu'un rôle (« Crédit/Débit » est un sens, pas la colonne des crédits). Alias par priorité,
  // puis colonne la plus à gauche.
  const pick = (role: CsvColumnRole, isMoney = false): number | null => {
    for (const alias of CSV_COLUMN_ALIASES[role]) {
      const found = normalized.findIndex(
        (cell, index) =>
          cell !== "" && !taken.has(index) && matchesAlias(cell, alias) && !(isMoney && isExcludedHeader(cell)),
      );
      if (found >= 0) {
        taken.add(found);
        return found;
      }
    }
    return null;
  };

  const date = pick("date");
  const direction = pick("direction");
  const amount = pick("amount", true);
  const credit = pick("credit", true);
  const debit = pick("debit", true);
  if (date === null || (amount === null && credit === null)) return null;

  const bankRef = pick("bankRef");
  const status = pick("status");
  const currency = pick("currency");
  const payer = pick("payer");
  const labels = normalized.flatMap((cell, index) =>
    !taken.has(index) && CSV_COLUMN_ALIASES.label.some((alias) => matchesAlias(cell, alias)) ? [index] : [],
  );
  return { date, amount, credit, debit, direction, bankRef, status, currency, payer, labels };
}

/** Première ligne d'en-tête dans les 30 premières lignes : index de la ligne et colonnes. */
function findHeader(rows: readonly Row[]): { index: number; columns: ColumnMap } | null {
  const limit = Math.min(rows.length, CSV_HEADER_SCAN_ROWS);
  for (let index = 0; index < limit; index += 1) {
    const columns = mapColumns(rows[index] ?? []);
    if (columns !== null) return { index, columns };
  }
  return null;
}

/** Le plus ancien de deux jours YYYY-MM-DD (comparaison lexicographique, valable pour ce format). */
function earliestDay(current: string | null, day: string): string {
  return current === null || day < current ? day : current;
}

function cellAt(row: Row, column: number | null): string {
  return column === null ? "" : (row[column] ?? "").trim();
}

/** Lit une cellule de montant : null si elle est vide, sinon des centimes, ou une erreur qui nomme la ligne. */
function readCents(cell: string, line: number): number | null {
  if (cell === "") return null;
  const amount = parseAmountToCents(cell);
  if (amount.ok) return amount.cents;
  if (amount.reason === "ambiguous") throw new BankParseError("csv_ambiguous_amount", { line });
  if (amount.reason === "too_precise") throw new BankParseError("amount_too_precise", { line });
  throw new BankParseError("csv_invalid_amount", { line });
}

/** Libellé : toutes les colonnes de libellé réunies par un espace, une partie identique n'apparaît qu'une fois. */
function readLabel(row: Row, columns: ColumnMap): string {
  const parts: string[] = [];
  for (const column of columns.labels) {
    const part = cleanText(row[column] ?? "", LABEL_MAX_LENGTH);
    if (part !== "" && !parts.includes(part)) parts.push(part);
  }
  return cleanText(parts.join(" "), LABEL_MAX_LENGTH);
}

function readCurrency(row: Row, columns: ColumnMap): string {
  const code = cellAt(row, columns.currency).toUpperCase();
  return CURRENCY_CODE.test(code) ? code : DEFAULT_CURRENCY;
}

/**
 * Montant du crédit en centimes, ou null si la ligne n'est pas un crédit : colonne crédit non nulle, ou montant signé
 * strictement positif ; avec une colonne de sens, seul un sens crédit compte.
 */
function creditCents(amount: number | null, credit: number | null, direction: string | null): number | null {
  if (credit !== null && credit > 0) return credit;
  if (amount === null || amount <= 0) return null;
  if (direction !== null && !CSV_CREDIT_DIRECTIONS.has(direction)) return null;
  return amount;
}

/**
 * Lit un relevé CSV. `periodFrom` et `periodTo` sont le premier et le dernier jour de toutes les lignes lues, débits
 * compris. Une ligne ignorée à cause de son statut (en attente, annulée, refusée) ne compte pas dans la période.
 * Les numéros de ligne sont les index 1-based des lignes de papaparse : exacts sauf après un champ entre guillemets
 * qui contient un saut de ligne, où ils sont approximatifs.
 */
export function parseCsv(text: string): ParsedStatement {
  const content = text.startsWith(BOM) ? text.slice(BOM.length) : text;
  const parsed = Papa.parse<string[]>(content, {
    delimiter: detectDelimiter(content),
    header: false,
    skipEmptyLines: false,
  });
  // Un guillemet ouvert jamais fermé avale toutes les lignes suivantes dans un seul champ : le fichier est refusé,
  // jamais lu à moitié (les crédits finaux disparaîtraient sans erreur). Un guillemet isolé en milieu de champ reste lu
  // littéralement par papaparse et n'émet pas cette erreur.
  const unterminated = parsed.errors.find((error) => error.type === "Quotes" && error.code === "MissingQuotes");
  if (unterminated) throw new BankParseError("csv_unterminated_quote", { line: (unterminated.row ?? 0) + 1 });
  const rows = parsed.data;
  const header = findHeader(rows);
  if (header === null) throw new BankParseError("csv_header_not_found");

  const { columns } = header;
  const credits: ParsedCredit[] = [];
  let skippedNonCredit = 0;
  let periodFrom: string | null = null;
  let periodTo: string | null = null;

  for (let index = header.index + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    const line = index + 1;
    if (row.every((cell) => cell.trim() === "")) continue;

    if (CSV_SKIPPED_STATUSES.has(normalizeHeader(cellAt(row, columns.status)))) {
      skippedNonCredit += 1;
      continue;
    }

    const dateCell = cellAt(row, columns.date);
    const amountCell = cellAt(row, columns.amount);
    const creditCell = cellAt(row, columns.credit);
    const debitCell = cellAt(row, columns.debit);
    const hasMoney = amountCell !== "" || creditCell !== "" || debitCell !== "";
    if (dateCell === "" && !hasMoney) continue;
    if (dateCell === "" || !hasMoney) throw new BankParseError("csv_missing_value", { line });

    const valueDay = parseBankDate(dateCell);
    if (valueDay === null) throw new BankParseError("csv_invalid_date", { line });

    // Toute cellule de montant non vide est lue, débit compris : une valeur illisible ne s'écarte jamais en silence.
    const amount = readCents(amountCell, line);
    const credit = readCents(creditCell, line);
    readCents(debitCell, line);

    // Les bornes de période précèdent le filtre des crédits : un relevé qui ne contient que des débits les fait avancer.
    periodFrom = earliestDay(periodFrom, valueDay);
    periodTo = periodTo === null ? valueDay : maxDay(periodTo, valueDay);

    const direction = columns.direction === null ? null : normalizeHeader(cellAt(row, columns.direction));
    const cents = creditCents(amount, credit, direction);
    if (cents === null) {
      skippedNonCredit += 1;
      continue;
    }
    const payer = cleanText(cellAt(row, columns.payer), PAYER_MAX_LENGTH);
    const bankRef = cleanText(cellAt(row, columns.bankRef), BANK_REF_MAX_LENGTH);
    credits.push({
      accountId: null,
      valueDay,
      amountCents: cents,
      currency: readCurrency(row, columns),
      label: readLabel(row, columns),
      payerName: payer === "" ? null : payer,
      bankRef: bankRef === "" ? null : bankRef,
    });
  }

  if (periodTo === null) throw new BankParseError("no_statement_date");
  return { format: "CSV", accountLabel: null, periodFrom, periodTo, credits, skippedNonCredit };
}
