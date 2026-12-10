// Point d'entrée de lecture d'un relevé : octets du fichier -> relevé lu. Le jeu de caractères est décidé par les octets,
// le format par le contenu (jamais par le nom du fichier), puis le lecteur du format lit le texte.

import { parseCamt053 } from "./camt053";
import { parseCsv } from "./csv";
import { decodeBytes } from "./decode";
import { detectFormat } from "./detect";
import { BankParseError } from "./errors";
import { parseOfx } from "./ofx";
import type { ParsedStatement } from "./types";

/** Lit un relevé. Une erreur de lecture est une `BankParseError` ; rien n'est écrit nulle part. */
export function parseStatement(buffer: Buffer): ParsedStatement {
  if (buffer.length === 0) throw new BankParseError("empty_file");
  const text = decodeBytes(buffer);
  const format = detectFormat(text);
  if (format === null) throw new BankParseError("unknown_format");
  if (format === "CAMT053") return parseCamt053(text);
  if (format === "OFX") return parseOfx(text);
  return parseCsv(text);
}
