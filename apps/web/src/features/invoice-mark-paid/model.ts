import type { InvoicePaymentMethod, MarkInvoicePaidInput } from "@kessel/shared";
import { i18n } from "@/shared/i18n";
import { formatDate } from "@/shared/lib/format";
import { mutationErrorMessage, parisDate } from "@/entities/invoice/model";

// Logique pure du dialog « Marquer comme payée » (D-13, C-04, C-12) : testable en node, sans DOM.
// Le serveur reste l'autorité (400 / 403 / 409) ; ici, aide UX uniquement.

// Libellés résolus à l'appel (getters) : les noms et la forme de l'export restent ceux que les specs lisent.
export const PAYMENT_METHOD_OPTIONS: ReadonlyArray<{ value: InvoicePaymentMethod; label: string }> = [
  {
    value: "TRANSFER",
    get label() {
      return i18n.t("invoice-payment:mark_paid.method.transfer");
    },
  },
  {
    value: "CHECK",
    get label() {
      return i18n.t("invoice-payment:mark_paid.method.check");
    },
  },
  {
    value: "OTHER",
    get label() {
      return i18n.t("invoice-payment:mark_paid.method.other");
    },
  },
];

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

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
  if (!form.date) errors.date = i18n.t("invoice-payment:mark_paid.validation.date_required");
  else if (form.date > bounds.today) errors.date = i18n.t("invoice-payment:mark_paid.validation.date_future");
  else if (bounds.issuedOn !== null && form.date < bounds.issuedOn) errors.date = i18n.t("invoice-payment:mark_paid.validation.date_before_issue");
  if (!form.method) errors.method = i18n.t("invoice-payment:mark_paid.validation.method_required");
  return errors;
}

/** À appeler après `validateMarkPaid` : le moyen est alors renseigné. */
export function toMarkPaidInput(form: { date: string; method: InvoicePaymentMethod }): MarkInvoicePaidInput {
  return { paidAt: `${form.date}T00:00:00.000Z`, method: form.method };
}

export function paidNoticeText(paidAt: string, method: InvoicePaymentMethod | null): string {
  const date = formatDate(paidAt);
  return method === null
    ? i18n.t("invoice-payment:mark_paid.paid_on", { date })
    : i18n.t("invoice-payment:mark_paid.paid_on_method", { date, method: paymentMethodLabel(method) });
}

export function markPaidSuccessMessage(invoiceNumber: string | null): string {
  return invoiceNumber
    ? i18n.t("invoice-payment:mark_paid.toast.success_numbered", { number: invoiceNumber })
    : i18n.t("invoice-payment:mark_paid.toast.success");
}

/** Message de toast d'une erreur de marquage : 403 owner-only, 409 avoir ou déjà payée, 400 date invalide. */
export function markPaidErrorMessage(error: unknown): string {
  return mutationErrorMessage(
    error,
    {
      [HTTP_FORBIDDEN]: i18n.t("invoice-payment:mark_paid.toast.owner_only"),
      [HTTP_CONFLICT]: i18n.t("invoice-payment:mark_paid.toast.conflict"),
      [HTTP_BAD_REQUEST]: i18n.t("invoice-payment:mark_paid.toast.invalid_date"),
    },
    i18n.t("invoice-payment:mark_paid.toast.generic_error"),
  );
}
