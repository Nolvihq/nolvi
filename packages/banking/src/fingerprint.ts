// Clé de dédoublonnage d'un crédit. Une référence bancaire exploitable donne une clé stable (référence, jour, montant,
// devise) ; à défaut, un hachage du contenu (jour, montant, devise, libellé normalisé). Dans les deux cas un indice
// d'occurrence fait survivre deux crédits réellement identiques d'un même fichier, et un second import du même fichier
// redonne les mêmes clés.
// La clé porte le compte (hachée) : les identifiants de transaction ne sont uniques que par compte.

import { createHash } from "node:crypto";
import { normalizeLabel } from "./normalize";
import type { FingerprintedCredit, ParsedCredit } from "./types";

const PLACEHOLDER_REFS = new Set(["NOTPROVIDED", "NONREF", "NOREF"]);
const SMALL_SEQUENCE_MAX_DIGITS = 5;
const NO_ACCOUNT = "-";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Faux si la référence est vide, un marqueur d'absence (`NOTPROVIDED`, `NONREF`, `NOREF`) ou un entier nu de 5
 * chiffres ou moins (compteur par fichier que certaines banques réutilisent).
 */
export function isUsableBankRef(ref: string | null | undefined): boolean {
  if (ref === null || ref === undefined) return false;
  const trimmed = ref.trim();
  if (trimmed === "") return false;
  if (PLACEHOLDER_REFS.has(trimmed.replace(/[\s_-]/g, "").toUpperCase())) return false;
  const isBareInteger = /^\d+$/.test(trimmed);
  return !(isBareInteger && trimmed.length <= SMALL_SEQUENCE_MAX_DIGITS);
}

/** Ajoute à chaque crédit sa clé de dédoublonnage, dans l'ordre d'entrée. */
export function fingerprintCredits(credits: readonly ParsedCredit[]): FingerprintedCredit[] {
  const occurrences = new Map<string, number>();
  return credits.map((credit) => {
    const account = credit.accountId ?? NO_ACCOUNT;
    // Une banque peut réutiliser une référence (FITID constant, compteur redémarré) : jour, montant et devise
    // l'accompagnent, et l'indice d'occurrence garde deux crédits strictement identiques d'un même fichier.
    const key =
      credit.bankRef !== null && isUsableBankRef(credit.bankRef)
        ? sha256Hex(`ref|${account}|${credit.bankRef.trim()}|${credit.valueDay}|${credit.amountCents}|${credit.currency}`)
        : sha256Hex(
            `content|${account}|${credit.valueDay}|${credit.amountCents}|${credit.currency}|${normalizeLabel(credit.label)}`,
          );
    const index = occurrences.get(key) ?? 0;
    occurrences.set(key, index + 1);
    return { ...credit, fingerprint: `${key}#${index}` };
  });
}
