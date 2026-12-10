// @nolvi/shared/contracts/banking : contrat du rapprochement bancaire (v1.4 phase 5, BANK-01 à BANK-06).
//
// SOURCE DE VÉRITÉ UNIQUE de l'API et du web : limites, value objects (miroirs des enums Prisma) et DTO.
// TypeScript PUR, aucun import de framework. Les montants transitent en STRING au boundary ("1200.00"), jamais en
// nombre. Les formes sont figées pour la phase : seul l'ajout d'un champ optionnel est permis.

import type { InvoiceStatus } from "./invoicing";

// === Limites ===

/** Taille maximale d'un relevé importé (le fichier brut n'est jamais stocké). */
export const BANK_FILE_MAX_BYTES = 5 * 1024 * 1024;

/** Extensions acceptées pour un relevé (CAMT.053, OFX ou CSV). */
export const BANK_FILE_EXTENSIONS = [".csv", ".txt", ".xml", ".ofx", ".qfx", ".camt"] as const;

/** Nombre maximal de crédits validés en un seul lot. */
export const BANK_CONFIRM_BATCH_MAX = 50;

/** Taille de page de la liste des transactions. */
export const BANK_TRANSACTIONS_PAGE_SIZE = 50;

/** Plafond de l'import de relevé : requêtes par fenêtre et par clé de limitation. */
export const BANK_IMPORT_THROTTLE_LIMIT = 10;
export const BANK_IMPORT_THROTTLE_TTL_MS = 60_000;

// === Value objects (miroirs des enums Prisma) ===

export const BankStatementFormat = {
  CAMT053: "CAMT053",
  OFX: "OFX",
  CSV: "CSV",
} as const;
export type BankStatementFormat = (typeof BankStatementFormat)[keyof typeof BankStatementFormat];

export const BankTransactionStatus = {
  UNMATCHED: "UNMATCHED",
  SUGGESTED: "SUGGESTED",
  CONFIRMED: "CONFIRMED",
  IGNORED: "IGNORED",
} as const;
export type BankTransactionStatus = (typeof BankTransactionStatus)[keyof typeof BankTransactionStatus];

export const BankMatchKind = {
  SAFE: "SAFE",
  REVIEW: "REVIEW",
} as const;
export type BankMatchKind = (typeof BankMatchKind)[keyof typeof BankMatchKind];

// === DTO ===

/** Résultat d'un import : compteurs du relevé et ventilation des suggestions. */
export interface BankImportResultDto {
  importId: string;
  format: BankStatementFormat;
  /** Compte masqué, null si le relevé n'en porte pas. */
  accountLabel: string | null;
  /** Dernier jour couvert par le relevé (YYYY-MM-DD), calculé sur toutes les lignes. */
  periodTo: string;
  parsedCredits: number;
  created: number;
  duplicates: number;
  skippedNonCredit: number;
  safe: number;
  review: number;
  unmatched: number;
}

/** Facture suggérée pour un crédit, forme réduite (aucun détail de ligne). */
export interface BankTransactionInvoiceDto {
  id: string;
  invoiceNumber: string | null;
  clientName: string | null;
  ttcTotal: string | null;
  status: InvoiceStatus;
  /** Jour d'émission (YYYY-MM-DD). */
  issuedDay: string | null;
}

export interface BankTransactionDto {
  id: string;
  importId: string;
  /** Date de valeur (YYYY-MM-DD). */
  valueDate: string;
  /** Montant du crédit, deux décimales ("1200.00"). */
  amount: string;
  currency: string;
  label: string;
  payerName: string | null;
  status: BankTransactionStatus;
  matchKind: BankMatchKind | null;
  /** Écart entre le crédit et le TTC de la facture ("-0.16"), null sans suggestion. */
  gap: string | null;
  invoice: BankTransactionInvoiceDto | null;
  /** Une facture liée existe et n'est plus ISSUED alors que le crédit est SUGGESTED. */
  invoiceSettled: boolean;
  /** Statut SUGGESTED, facture liée ISSUED, même devise, jour de valeur >= jour d'émission. */
  confirmable: boolean;
  decidedAt: string | null;
}

export interface BankTransactionListDto {
  items: BankTransactionDto[];
  total: number;
  page: number;
  pageSize: number;
  /** Fraîcheur des relevés : fin de période la plus récente du compte le moins à jour (YYYY-MM-DD), null sans import. */
  statementUpTo: string | null;
}

export interface ConfirmBankTransactionInput {
  /** Facture choisie par le propriétaire quand le crédit n'en suggère aucune ou qu'il en change. */
  invoiceId?: string;
}

export interface ConfirmBankBatchInput {
  ids: string[];
}

/**
 * Résultat d'un crédit dans un lot. `message` est traduit par le serveur dans la langue de la requête : le filtre
 * global ne traduit que les corps d'exception, jamais un corps 200.
 */
export type BankConfirmItemResultDto =
  | { id: string; ok: true; invoiceId: string }
  | { id: string; ok: false; errorKey: string; message: string };

export interface BankConfirmBatchResultDto {
  results: BankConfirmItemResultDto[];
  confirmed: number;
  failed: number;
}
