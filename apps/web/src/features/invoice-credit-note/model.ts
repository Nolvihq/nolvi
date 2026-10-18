import type { InvoiceStatus } from "@kessel/shared";

// Logique pure du dialog d'avoir (testable en node, sans DOM).
// WR-08 : un avoir sur une facture déjà payée n'enregistre aucun remboursement ; le propriétaire est
// prévenu que le remboursement du client reste à faire hors de Kessel.

const PAID_REFUND_WARNING = "Cette facture est déjà payée : le remboursement est à effectuer manuellement.";

export function creditNoteRefundWarning(status: InvoiceStatus): string | null {
  return status === "PAID" ? PAID_REFUND_WARNING : null;
}
