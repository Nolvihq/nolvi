// Lecteur CSV d'un relevé bancaire : disposition à point-virgule `Date;Libellé;Montant`. Le plan 05-03 remplace la
// recherche d'en-tête par le dictionnaire d'alias complet et la détection du séparateur, derrière la même signature.
// Politique de ligne : une ligne sans date ni montant (vide, pied de page) est ignorée ; une date sans montant ou un
// montant sans date, un montant ou une date illisibles refusent TOUT le fichier avec le numéro de ligne. Aucun texte
// du fichier n'entre dans un message d'erreur.

import Papa from "papaparse";
import { parseAmountToCents } from "./amount";
import { maxDay, parseBankDate } from "./date";
import { BankParseError } from "./errors";
import { LABEL_MAX_LENGTH, cleanText } from "./normalize";
import type { ParsedCredit, ParsedStatement } from "./types";

const CSV_DELIMITER = ";";
const HEADER_SCAN_ROWS = 30;
const DEFAULT_CURRENCY = "EUR";

interface ColumnIndexes {
  date: number;
  label: number;
  amount: number;
}

/** Minuscules, sans accents, sans caractère non alphanumérique : `Libellé` donne `libelle`. */
function normalizeHeaderCell(cell: string): string {
  return cell
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Colonnes date, libellé et montant d'une ligne d'en-tête, null si l'une des trois manque. */
function matchHeader(row: readonly string[]): ColumnIndexes | null {
  const cells = row.map(normalizeHeaderCell);
  const date = cells.findIndex((cell) => cell.includes("date"));
  const label = cells.findIndex((cell) => cell.startsWith("libelle"));
  const amount = cells.findIndex((cell) => cell.startsWith("montant"));
  return date >= 0 && label >= 0 && amount >= 0 ? { date, label, amount } : null;
}

/** Première ligne d'en-tête dans les 30 premières lignes : index de la ligne et colonnes. */
function findHeader(rows: readonly (readonly string[])[]): { index: number; columns: ColumnIndexes } | null {
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let index = 0; index < limit; index += 1) {
    const columns = matchHeader(rows[index] ?? []);
    if (columns !== null) return { index, columns };
  }
  return null;
}

/** Lit un relevé CSV à point-virgule. `periodTo` est le dernier jour de toutes les lignes lues, débits compris. */
export function parseCsv(text: string): ParsedStatement {
  const parsed = Papa.parse<string[]>(text, { delimiter: CSV_DELIMITER, header: false, skipEmptyLines: "greedy" });
  const rows = parsed.data;
  const header = findHeader(rows);
  if (header === null) throw new BankParseError("csv_header_not_found");

  const { columns } = header;
  const credits: ParsedCredit[] = [];
  let skippedNonCredit = 0;
  let periodTo: string | null = null;

  for (let index = header.index + 1; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    const line = index + 1;
    const dateCell = (row[columns.date] ?? "").trim();
    const amountCell = (row[columns.amount] ?? "").trim();
    if (dateCell === "" && amountCell === "") continue;
    if (dateCell === "" || amountCell === "") throw new BankParseError("csv_missing_value", { line });

    const valueDay = parseBankDate(dateCell);
    if (valueDay === null) throw new BankParseError("csv_invalid_date", { line });

    const amount = parseAmountToCents(amountCell);
    if (!amount.ok) {
      if (amount.reason === "ambiguous") throw new BankParseError("csv_ambiguous_amount", { line });
      if (amount.reason === "too_precise") throw new BankParseError("amount_too_precise", { line });
      throw new BankParseError("csv_invalid_amount", { line });
    }

    // La fin de période précède le filtre des crédits : un relevé qui ne contient que des débits la fait avancer.
    periodTo = periodTo === null ? valueDay : maxDay(periodTo, valueDay);

    if (amount.cents <= 0) {
      skippedNonCredit += 1;
      continue;
    }
    credits.push({
      accountId: null,
      valueDay,
      amountCents: amount.cents,
      currency: DEFAULT_CURRENCY,
      label: cleanText(row[columns.label] ?? "", LABEL_MAX_LENGTH),
      payerName: null,
      bankRef: null,
    });
  }

  if (periodTo === null) throw new BankParseError("no_statement_date");
  return { format: "CSV", accountLabel: null, periodFrom: null, periodTo, credits, skippedNonCredit };
}
