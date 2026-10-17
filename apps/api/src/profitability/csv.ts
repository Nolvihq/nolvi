// Écriture CSV pour Excel FR (D-15) : UTF-8 avec BOM, séparateur ';', CRLF, virgule décimale.
//
// Neutralisation des formules (CWE-1236) : les APPELANTS l'appliquent aux colonnes TEXTE uniquement
// (client, projet, tâche, membre) via neutralizeFormula. Les colonnes numériques sont des chaînes déjà
// formatées (formatDecimalFr) et restent intactes : un avoir "-120,00" doit rester un nombre.
// C'est pourquoi l'option `escapeFormulae` de papaparse n'est PAS utilisée (elle préfixerait les montants négatifs).
import Papa from "papaparse";

const BOM = String.fromCharCode(0xfeff);
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/** Préfixe d'une apostrophe un texte qu'Excel interpréterait comme une formule. */
export function neutralizeFormula(s: string): string {
  return FORMULA_TRIGGER.test(s) ? `'${s}` : s;
}

/** "-1234.50" -> "-1234,50" : virgule décimale FR, aucun séparateur de milliers. */
export function formatDecimalFr(s: string): string {
  return s.replace(".", ",");
}

export function toExcelFrCsv(fields: string[], rows: string[][]): Buffer {
  // Papaparse ajoute un CRLF final quand `data` est vide : fenêtre vide -> en-tête seul, sans ligne vide.
  const input = rows.length === 0 ? [fields] : { fields, data: rows };
  const csv = Papa.unparse(input, { delimiter: ";", newline: "\r\n" });
  return Buffer.from(BOM + csv, "utf8");
}
