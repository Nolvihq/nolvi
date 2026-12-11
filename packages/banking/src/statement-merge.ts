// Fusion des blocs de relevé d'un fichier CAMT.053 ou OFX : un fichier peut porter plusieurs comptes.

import { maxDay } from "./date";
import { BankParseError } from "./errors";
import { maskAccountId } from "./normalize";
import type { BankFormat, ParsedCredit, ParsedStatement } from "./types";

/** Lecture d'un seul bloc de relevé (un compte), avant fusion. */
export interface StatementRead {
  accountId: string | null;
  credits: ParsedCredit[];
  skipped: number;
  periodFrom: string | null;
  periodTo: string | null;
}

/** Fusionne les blocs : période = union des périodes, compte affiché = celui du premier bloc, masqué. */
export function mergeStatementReads(format: BankFormat, reads: StatementRead[]): ParsedStatement {
  let periodFrom: string | null = null;
  let periodTo: string | null = null;
  for (const read of reads) {
    if (read.periodFrom !== null && (periodFrom === null || read.periodFrom < periodFrom)) periodFrom = read.periodFrom;
    if (read.periodTo !== null) periodTo = periodTo === null ? read.periodTo : maxDay(periodTo, read.periodTo);
  }
  if (periodTo === null) throw new BankParseError("no_statement_date");

  const firstAccount = reads[0]?.accountId ?? null;
  return {
    format,
    accountLabel: firstAccount === null ? null : maskAccountId(firstAccount),
    periodFrom,
    periodTo,
    credits: reads.flatMap((read) => read.credits),
    skippedNonCredit: reads.reduce((total, read) => total + read.skipped, 0),
  };
}
