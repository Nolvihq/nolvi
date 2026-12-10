// Lecture d'un montant de relevé (texte libre d'un export bancaire) en centimes entiers. Aucune devinette :
// un montant ambigu ou trop précis est refusé, jamais arrondi ni deviné. Expressions linéaires uniquement.

import { toCents } from "@nolvi/shared";

export type AmountParseResult =
  | { ok: true; cents: number }
  | { ok: false; reason: "invalid" | "ambiguous" | "too_precise" };

// Borne de la colonne Int de Postgres (centimes) : au-delà, l'insertion échouerait.
const MAX_CENTS = 2_147_483_647;
const MAX_INTEGER_DIGITS = 10;
const MAX_DECIMALS = 2;
const AMBIGUOUS_DOT_DECIMALS = 3;

const INVALID: AmountParseResult = { ok: false, reason: "invalid" };

/** Compte les occurrences d'un caractère. */
function countChar(value: string, char: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i += 1) if (value[i] === char) count += 1;
  return count;
}

/** Retire espaces (dont U+00A0 et U+202F), symboles monétaires et « EUR ». */
function stripNoise(raw: string): string {
  return raw
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(/[€$£]/g, "")
    .replace(/EUR/gi, "");
}

/** Sépare le signe du corps : `(x)`, `-x` et le moins typographique U+2212 valent négatif, `+x` positif. */
function splitSign(value: string): { negative: boolean; body: string } {
  if (value.startsWith("(") && value.endsWith(")")) return { negative: true, body: value.slice(1, -1) };
  if (value.startsWith("-") || value.startsWith("\u2212")) return { negative: true, body: value.slice(1) };
  if (value.startsWith("+")) return { negative: false, body: value.slice(1) };
  return { negative: false, body: value };
}

/**
 * Sépare partie entière et décimale d'un corps de chiffres, points et virgules.
 * Le dernier séparateur est décimal quand les deux apparaissent ; une virgule seule est décimale ; un point seul
 * suivi d'exactement trois chiffres est ambigu (1.234 : un millier ou trois décimales).
 */
function splitDecimal(body: string): { integer: string; decimals: string } | "invalid" | "ambiguous" {
  const lastDot = body.lastIndexOf(".");
  const lastComma = body.lastIndexOf(",");
  const dots = countChar(body, ".");
  const commas = countChar(body, ",");

  if (dots === 0 && commas === 0) return { integer: body, decimals: "" };

  if (dots > 0 && commas > 0) {
    const decimalChar = lastDot > lastComma ? "." : ",";
    const thousandsChar = decimalChar === "." ? "," : ".";
    if (countChar(body, decimalChar) !== 1) return "invalid";
    const at = body.lastIndexOf(decimalChar);
    return {
      integer: body.slice(0, at).split(thousandsChar).join(""),
      decimals: body.slice(at + 1),
    };
  }

  const separator = commas > 0 ? "," : ".";
  if (countChar(body, separator) !== 1) return "invalid";
  const at = body.indexOf(separator);
  const decimals = body.slice(at + 1);
  if (separator === "." && decimals.length === AMBIGUOUS_DOT_DECIMALS) return "ambiguous";
  return { integer: body.slice(0, at), decimals };
}

/** Lit un montant de relevé en centimes (négatif pour un débit). */
export function parseAmountToCents(raw: string): AmountParseResult {
  const { negative, body } = splitSign(stripNoise(raw));
  if (body === "" || !/^[0-9.,]+$/.test(body)) return INVALID;

  const parts = splitDecimal(body);
  if (parts === "invalid") return INVALID;
  if (parts === "ambiguous") return { ok: false, reason: "ambiguous" };

  const { integer, decimals } = parts;
  if (integer === "" && decimals === "") return INVALID;
  if (!/^[0-9]*$/.test(integer) || !/^[0-9]*$/.test(decimals)) return INVALID;
  if (integer.length > MAX_INTEGER_DIGITS) return INVALID;
  if (decimals.length > MAX_DECIMALS) return { ok: false, reason: "too_precise" };

  const cents = toCents(`${integer === "" ? "0" : integer}.${decimals === "" ? "0" : decimals}`);
  if (cents > MAX_CENTS) return INVALID;
  return { ok: true, cents: negative && cents !== 0 ? -cents : cents };
}
