import type { InvoiceDocType, InvoiceLineDto, InvoiceStatus } from "@kessel/shared";
import { isDepositDeductionLine } from "@/entities/invoice/model";

// Logique pure du dialog d'avoir (testable en node, sans DOM).
// WR-08 : un avoir sur une facture déjà payée n'enregistre aucun remboursement ; le propriétaire est
// prévenu que le remboursement du client reste à faire hors de Kessel.

const PAID_REFUND_WARNING = "Cette facture est déjà payée : le remboursement est à effectuer manuellement.";

export function creditNoteRefundWarning(status: InvoiceStatus): string | null {
  return status === "PAID" ? PAID_REFUND_WARNING : null;
}

const DEPOSIT_NO_LONGER_DEDUCTIBLE =
  "L'acompte ne sera plus déductible. Le remboursement du client reste à faire hors de Kessel.";
const DEPOSITS_RELEASED = "Les acomptes déduits par cette facture redeviendront disponibles.";
const DRAFT_ENTRY_LABEL = "Brouillon";

/** D-20, D-21 : notices propres aux acomptes sous celles du dialogue d'avoir ; aucune pour une autre facture. */
export function creditNoteDepositNotices(inv: {
  isDeposit: boolean;
  docType: InvoiceDocType;
  lines: readonly Pick<InvoiceLineDto, "sourceType" | "quantity">[];
}): string[] {
  const notices: string[] = [];
  if (inv.isDeposit) notices.push(DEPOSIT_NO_LONGER_DEDUCTIBLE);
  if (inv.lines.some((line) => isDepositDeductionLine(line, inv.docType))) notices.push(DEPOSITS_RELEASED);
  return notices;
}

/** D-20 : entrées du bloc de refus, une par facture qui reprend l'acompte ; un brouillon n'a pas de numéro. */
export function citedRefusalEntries(
  citedBy: readonly { id: string; invoiceNumber: string | null }[],
): { id: string; label: string }[] {
  return citedBy.map(({ id, invoiceNumber }) => ({
    id,
    label: invoiceNumber === null ? DRAFT_ENTRY_LABEL : `Facture ${invoiceNumber}`,
  }));
}
