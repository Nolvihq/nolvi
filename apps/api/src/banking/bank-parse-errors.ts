import { BadRequestException } from "@nestjs/common";
import type { BankParseError, BankParseErrorCode } from "@nolvi/banking";

// Correspondance code de lecture -> clé du catalogue `banking.parse.<code>`. Une entrée par ligne et la clé en
// littéral : aucune clé n'est construite à partir d'une variable, pour que `tests/i18n-keys.spec.ts` les lise toutes.
export const BANK_PARSE_I18N: Record<BankParseErrorCode, { i18nKey: string }> = {
  empty_file: { i18nKey: "banking.parse.empty_file" },
  unknown_format: { i18nKey: "banking.parse.unknown_format" },
  xml_forbidden_declaration: { i18nKey: "banking.parse.xml_forbidden_declaration" },
  xml_malformed: { i18nKey: "banking.parse.xml_malformed" },
  xml_unknown_entity: { i18nKey: "banking.parse.xml_unknown_entity" },
  xml_invalid_character: { i18nKey: "banking.parse.xml_invalid_character" },
  xml_too_complex: { i18nKey: "banking.parse.xml_too_complex" },
  camt_no_statement: { i18nKey: "banking.parse.camt_no_statement" },
  camt_invalid_value: { i18nKey: "banking.parse.camt_invalid_value" },
  ofx_credit_card_unsupported: { i18nKey: "banking.parse.ofx_credit_card_unsupported" },
  ofx_no_statement: { i18nKey: "banking.parse.ofx_no_statement" },
  ofx_invalid_value: { i18nKey: "banking.parse.ofx_invalid_value" },
  csv_header_not_found: { i18nKey: "banking.parse.csv_header_not_found" },
  csv_invalid_amount: { i18nKey: "banking.parse.csv_invalid_amount" },
  csv_ambiguous_amount: { i18nKey: "banking.parse.csv_ambiguous_amount" },
  csv_invalid_date: { i18nKey: "banking.parse.csv_invalid_date" },
  csv_missing_value: { i18nKey: "banking.parse.csv_missing_value" },
  csv_unterminated_quote: { i18nKey: "banking.parse.csv_unterminated_quote" },
  amount_too_precise: { i18nKey: "banking.parse.amount_too_precise" },
  no_statement_date: { i18nKey: "banking.parse.no_statement_date" },
};

/** Erreur 400 d'un relevé illisible : le filtre global traduit la clé, la ligne et l'élément remplissent les `{…}`. */
export function toBankParseHttpError(error: BankParseError): BadRequestException {
  return new BadRequestException({
    message: "Relevé bancaire illisible.",
    i18nKey: BANK_PARSE_I18N[error.code].i18nKey,
    i18nArgs: { line: error.line, element: error.element },
  });
}
