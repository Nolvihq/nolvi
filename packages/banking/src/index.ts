// @nolvi/banking : paquet de domaine du rapprochement bancaire (v1.4 phase 5).
// Lecteurs de relevés et rapprocheur purs, persistance scopée par org. Ce fichier est le SEUL point d'export public.
export const BANKING_MODULE = { name: "banking" } as const;

export { BankingService } from "./banking.service";
export type { ListTransactionsOptions, RecordImportInput, RecordImportResult } from "./banking.service";
export { BankParseError } from "./errors";
export type { BankParseErrorCode, BankParseErrorLocation } from "./errors";
export { fingerprintCredits } from "./fingerprint";
export { invoiceNumberPattern, matchCredits } from "./matcher";
export type { MatchInput, MatchResult, OpenInvoice } from "./matcher";
export { parseStatement } from "./statement";
export type { BankFormat, FingerprintedCredit, ParsedCredit, ParsedStatement } from "./types";
