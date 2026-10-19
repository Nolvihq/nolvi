import type { InvoicePaymentMethod, MarkInvoicePaidInput } from "@kessel/shared";
import { formatDateParis, parisDate } from "@/entities/invoice/model";

// Logique pure du dialog « Marquer comme payée » (D-13, C-04, C-12) : testable en node, sans DOM.
// Le serveur reste l'autorité (400 / 403 / 409) ; ici, aide UX uniquement.

export const PAYMENT_METHOD_OPTIONS: ReadonlyArray<{ value: InvoicePaymentMethod; label: string }> = [
  { value: "TRANSFER", label: "Virement" },
  { value: "CHECK", label: "Chèque" },
  { value: "OTHER", label: "Autre" },
];

export const MARK_PAID_OWNER_ONLY_TOAST = "Seul le propriétaire peut marquer une facture comme payée.";
export const MARK_PAID_CONFLICT_TOAST =
  "Cette facture ne peut plus être marquée comme payée (avoir existant ou déjà payée).";
export const MARK_PAID_INVALID_DATE_TOAST = "Date de paiement invalide.";
export const MARK_PAID_GENERIC_ERROR_TOAST = "Impossible d'enregistrer le paiement. Réessayez.";

const DATE_REQUIRED = "Date de paiement requise.";
const DATE_IN_FUTURE = "La date de paiement ne peut pas être dans le futur.";
const DATE_BEFORE_ISSUE = "La date de paiement ne peut pas précéder la date d'émission.";
const METHOD_REQUIRED = "Choisissez un moyen de paiement.";

export type MarkPaidForm = { date: string; method: InvoicePaymentMethod | "" };
export type MarkPaidErrors = Partial<Record<"date" | "method", string>>;

export function paymentMethodLabel(method: InvoicePaymentMethod): string {
  return PAYMENT_METHOD_OPTIONS.find((option) => option.value === method)?.label ?? method;
}

/** Jour calendaire courant en Europe/Paris, au format YYYY-MM-DD. */
export function todayParisYmd(now: Date = new Date()): string {
  return parisDate(now);
}

/** Dates YYYY-MM-DD comparées lexicographiquement : aucune Date locale en jeu. */
export function validateMarkPaid(
  form: MarkPaidForm,
  bounds: { today: string; issuedOn: string | null },
): MarkPaidErrors {
  const errors: MarkPaidErrors = {};
  if (!form.date) errors.date = DATE_REQUIRED;
  else if (form.date > bounds.today) errors.date = DATE_IN_FUTURE;
  else if (bounds.issuedOn !== null && form.date < bounds.issuedOn) errors.date = DATE_BEFORE_ISSUE;
  if (!form.method) errors.method = METHOD_REQUIRED;
  return errors;
}

/** À appeler après `validateMarkPaid` : le moyen est alors renseigné. */
export function toMarkPaidInput(form: { date: string; method: InvoicePaymentMethod }): MarkInvoicePaidInput {
  return { paidAt: `${form.date}T00:00:00.000Z`, method: form.method };
}

export function paidNoticeText(paidAt: string, method: InvoicePaymentMethod | null): string {
  const base = `Payée le ${formatDateParis(paidAt)}`;
  return method === null ? base : `${base} · ${paymentMethodLabel(method)}`;
}

export function markPaidSuccessMessage(invoiceNumber: string | null): string {
  return invoiceNumber ? `Facture ${invoiceNumber} marquée comme payée.` : "Facture marquée comme payée.";
}
