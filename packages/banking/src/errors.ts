// Erreurs de lecture d'un relevé bancaire. Le message d'une erreur est TOUJOURS le code (anglais, jamais du texte
// copié du fichier) : un relevé contient des données de tiers, rien de ce qu'il contient ne doit finir dans un
// message, un journal ou un corps de réponse. Le message affiché à l'utilisateur vient du catalogue
// `banking.parse.<code>` de l'API.

/** Les 20 codes de lecture, complets pour la phase (les catalogues FR et EN les portent tous). */
export type BankParseErrorCode =
  | "empty_file"
  | "unknown_format"
  | "xml_forbidden_declaration"
  | "xml_malformed"
  | "xml_unknown_entity"
  | "xml_invalid_character"
  | "xml_too_complex"
  | "camt_no_statement"
  | "camt_invalid_value"
  | "ofx_credit_card_unsupported"
  | "ofx_no_statement"
  | "ofx_invalid_value"
  | "csv_header_not_found"
  | "csv_invalid_amount"
  | "csv_ambiguous_amount"
  | "csv_invalid_date"
  | "csv_missing_value"
  | "csv_unterminated_quote"
  | "amount_too_precise"
  | "no_statement_date";

/** Localisation optionnelle d'une erreur : numéro de ligne (nombre) et nom de balise (jamais une valeur du fichier). */
export interface BankParseErrorLocation {
  line?: number;
  element?: string;
}

export class BankParseError extends Error {
  readonly code: BankParseErrorCode;
  readonly line?: number;
  readonly element?: string;

  constructor(code: BankParseErrorCode, location: BankParseErrorLocation = {}) {
    super(code);
    this.name = "BankParseError";
    this.code = code;
    if (location.line !== undefined) this.line = location.line;
    if (location.element !== undefined) this.element = location.element;
  }
}
