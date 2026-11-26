import type { InvoiceDocType, InvoiceLineDto, InvoiceStatus } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { isDepositDeductionLine } from "@/entities/invoice/model";

// Logique pure du dialog d'avoir (testable en node, sans DOM).
// WR-08 : un avoir sur une facture déjà payée n'enregistre aucun remboursement ; le propriétaire est
// prévenu que le remboursement du client reste à faire hors de Kessel.

export function creditNoteRefundWarning(status: InvoiceStatus): string | null {
  return status === "PAID" ? i18n.t("invoice-issue:credit_note.refund_warning") : null;
}

/** D-20, D-21 : notices propres aux acomptes sous celles du dialogue d'avoir ; aucune pour une autre facture. */
export function creditNoteDepositNotices(inv: {
  isDeposit: boolean;
  docType: InvoiceDocType;
  lines: readonly Pick<InvoiceLineDto, "sourceType" | "quantity">[];
}): string[] {
  const notices: string[] = [];
  if (inv.isDeposit) notices.push(i18n.t("invoice-issue:credit_note.deposit_no_longer_deductible"));
  if (inv.lines.some((line) => isDepositDeductionLine(line, inv.docType))) notices.push(i18n.t("invoice-issue:credit_note.deposits_released"));
  return notices;
}

/** D-20 : entrées du bloc de refus, une par facture qui reprend l'acompte ; un brouillon n'a pas de numéro. */
export function citedRefusalEntries(
  citedBy: readonly { id: string; invoiceNumber: string | null }[],
): { id: string; label: string }[] {
  return citedBy.map(({ id, invoiceNumber }) => ({
    id,
    label:
      invoiceNumber === null
        ? i18n.t("invoice-issue:credit_note.draft_entry")
        : i18n.t("invoice-issue:credit_note.invoice_entry", { number: invoiceNumber }),
  }));
}
