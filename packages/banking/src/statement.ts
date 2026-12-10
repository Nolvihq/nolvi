// Point d'entrée de lecture d'un relevé : octets du fichier -> relevé lu. Cette tranche ne lit que le CSV en UTF-8 ; le
// plan 05-04 ajoute la détection du jeu de caractères et du format (CAMT, OFX) derrière la même signature.

import { parseCsv } from "./csv";
import { BankParseError } from "./errors";
import type { ParsedStatement } from "./types";

const UTF8_BOM = "﻿";

/** Lit un relevé. Une erreur de lecture est une `BankParseError` ; rien n'est écrit nulle part. */
export function parseStatement(buffer: Buffer): ParsedStatement {
  if (buffer.length === 0) throw new BankParseError("empty_file");
  const decoded = buffer.toString("utf8");
  const text = decoded.startsWith(UTF8_BOM) ? decoded.slice(UTF8_BOM.length) : decoded;
  return parseCsv(text);
}
