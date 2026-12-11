// v1.4 Phase 2 : contrat du remboursement sur avoir. Vocabulaire figé par la décision du propriétaire
// (02-01, checkpoint 3 : D-11, A-05, C1). TypeScript pur, sans dépendance Nest, Prisma ni Node.
import type { InvoicePaymentMethod } from "./invoicing";

// Statut d'une ligne Refund. SUCCEEDED -> FAILED reste possible (retour bancaire tardif, C1) ;
// MANUAL_DONE est terminal.
export const RefundStatus = {
  QUEUED: "QUEUED",
  BLOCKED: "BLOCKED",
  SUBMITTING: "SUBMITTING",
  PENDING: "PENDING",
  SUCCEEDED: "SUCCEEDED",
  FAILED: "FAILED",
  MANUAL_REQUIRED: "MANUAL_REQUIRED",
  MANUAL_DONE: "MANUAL_DONE",
  NOT_REQUIRED: "NOT_REQUIRED",
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];

// Raison d'un blocage (statut BLOCKED), reprise automatique sauf DISPUTE_LOST.
export const RefundBlockReason = {
  DISPUTE_OPEN: "DISPUTE_OPEN",
  DISPUTE_LOST: "DISPUTE_LOST",
  PAYMENT_UNSETTLED: "PAYMENT_UNSETTLED",
} as const;
export type RefundBlockReason = (typeof RefundBlockReason)[keyof typeof RefundBlockReason];

// Canal du paiement d'origine.
export const RefundChannel = {
  CARD: "CARD",
  SEPA_DEBIT: "SEPA_DEBIT",
  OTHER: "OTHER",
} as const;
export type RefundChannel = (typeof RefundChannel)[keyof typeof RefundChannel];

// Nature d'une entrée du journal RefundEvent (append-only).
export const RefundEventKind = {
  CREATED: "CREATED",
  SUBMITTED: "SUBMITTED",
  PENDING: "PENDING",
  SUCCEEDED: "SUCCEEDED",
  FAILED: "FAILED",
  BLOCKED: "BLOCKED",
  RESUMED: "RESUMED",
  NOT_REQUIRED: "NOT_REQUIRED",
  RETRIED: "RETRIED",
  MANUAL_MARKED: "MANUAL_MARKED",
  DISPUTE_NOTED: "DISPUTE_NOTED",
  STRIPE_CANCELED: "STRIPE_CANCELED",
} as const;
export type RefundEventKind = (typeof RefundEventKind)[keyof typeof RefundEventKind];

// Codes d'échec bornés (D-12) : jamais le message Stripe. LATE_FAILURE remplace SEPA_LATE_FAILURE de l'UI-SPEC,
// la carte choisit la formulation SEPA d'après le canal.
export const RefundFailureCode = {
  BANK_DECLINED: "BANK_DECLINED",
  INSUFFICIENT_BALANCE: "INSUFFICIENT_BALANCE",
  ALREADY_REFUNDED: "ALREADY_REFUNDED",
  LATE_FAILURE: "LATE_FAILURE",
  CANCELED: "CANCELED",
  REQUIRES_ACTION: "REQUIRES_ACTION",
  RETRIES_EXHAUSTED: "RETRIES_EXHAUSTED",
  REFUND_WINDOW: "REFUND_WINDOW",
  MULTIPLE_PAYMENTS: "MULTIPLE_PAYMENTS",
  INVALID_REQUEST: "INVALID_REQUEST",
  UNKNOWN: "UNKNOWN",
} as const;
export type RefundFailureCode = (typeof RefundFailureCode)[keyof typeof RefundFailureCode];

export const REFUND_FAILURE_CODES: readonly RefundFailureCode[] = Object.values(RefundFailureCode);

// Statuts non terminaux : un remboursement dans l'un d'eux est encore « en cours ».
export const REFUND_NON_TERMINAL_STATUSES: readonly RefundStatus[] = [
  RefundStatus.QUEUED,
  RefundStatus.SUBMITTING,
  RefundStatus.PENDING,
  RefundStatus.BLOCKED,
];

// Entrée de l'historique d'un remboursement (D-11). Le code est borné (statut, raison de blocage ou code d'échec) :
// jamais un message ni un identifiant Stripe (D-12).
export interface RefundEventDto {
  kind: RefundEventKind;
  code: string | null;
  occurredAt: string;
}

// Remboursement d'un avoir tel que la carte le lit (D-11, D-12). Aucun identifiant Stripe (remboursement, PaymentIntent)
// n'y figure. canRetry et canMarkManual sont calculés côté API : le web n'en refait pas la règle.
export interface RefundDto {
  id: string;
  creditNoteId: string;
  invoiceId: string;
  status: RefundStatus;
  blockReason: RefundBlockReason | null;
  channel: RefundChannel | null;
  failureCode: RefundFailureCode | null;
  amountCents: number;
  currency: string;
  createdAt: string;
  succeededAt: string | null;
  failedAt: string | null;
  // date : le jour calendaire AAAA-MM-JJ saisi par l'owner (stocké à minuit UTC, comme la date d'un paiement manuel).
  manual: { date: string; method: InvoicePaymentMethod; note: string | null } | null;
  canRetry: boolean;
  canMarkManual: boolean;
  events: RefundEventDto[];
}

// Réponse de GET /api/invoices/:creditNoteId/refund : null pour un avoir sans remboursement (avoir antérieur, D-04).
export interface RefundLookupDto {
  refund: RefundDto | null;
}

// Corps de POST /api/invoices/:creditNoteId/refund/mark-manual (D-19) : le jour (ISO 8601), le moyen et une note libre.
export interface MarkRefundManualInput {
  date: string;
  method: InvoicePaymentMethod;
  note?: string;
}
