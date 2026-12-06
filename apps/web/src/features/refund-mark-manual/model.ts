import type { InvoicePaymentMethod, MarkRefundManualInput } from "@nolvi/shared";
import { i18n } from "@/shared/i18n";
import { mutationErrorMessage, parisDate } from "@/entities/invoice/model";

// Logique pure du dialog « Marquer comme remboursé hors Stripe » (D-19, UI-SPEC S3) : testable en node, sans DOM.
// Le serveur reste l'autorité (400 / 403 / 409) ; ici, aide UX uniquement. Aucun texte de l'API n'est jamais affiché.

// Libellés résolus à l'appel (getters) : aucun `t()` à la portée du module.
export const REFUND_METHOD_OPTIONS: ReadonlyArray<{ value: InvoicePaymentMethod; label: string }> = [
  {
    value: "TRANSFER",
    get label() {
      return i18n.t("refund:mark.method.transfer");
    },
  },
  {
    value: "CHECK",
    get label() {
      return i18n.t("refund:mark.method.check");
    },
  },
  {
    value: "OTHER",
    get label() {
      return i18n.t("refund:mark.method.other");
    },
  },
];

// Même borne que le `@MaxLength` du DTO serveur.
export const REFUND_NOTE_MAX_LENGTH = 500;

const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_CONFLICT = 409;

export type MarkRefundedForm = { date: string; method: InvoicePaymentMethod | ""; note: string };
export type MarkRefundedErrors = Partial<Record<"date" | "method" | "note", string>>;

/** Jour calendaire courant en Europe/Paris, au format YYYY-MM-DD. */
export function todayParisYmd(now: Date = new Date()): string {
  return parisDate(now);
}

/** Dates YYYY-MM-DD comparées lexicographiquement : aucune Date locale en jeu. */
export function validateMarkRefunded(
  form: MarkRefundedForm,
  bounds: { today: string; issuedOn: string | null },
): MarkRefundedErrors {
  const errors: MarkRefundedErrors = {};
  if (!form.date) errors.date = i18n.t("refund:mark.date_required");
  else if (form.date > bounds.today || (bounds.issuedOn !== null && form.date < bounds.issuedOn)) {
    errors.date = i18n.t("refund:mark.date_error");
  }
  if (!form.method) errors.method = i18n.t("refund:mark.method_required");
  if (form.note.trim().length > REFUND_NOTE_MAX_LENGTH) errors.note = i18n.t("refund:mark.note_error");
  return errors;
}

/** À appeler après `validateMarkRefunded` : le moyen est alors renseigné. Une note vide est omise. */
export function toMarkRefundInput(form: {
  date: string;
  method: InvoicePaymentMethod;
  note: string;
}): MarkRefundManualInput {
  const note = form.note.trim();
  const input: MarkRefundManualInput = { date: `${form.date}T00:00:00.000Z`, method: form.method };
  return note === "" ? input : { ...input, note };
}

/** Message de toast d'une erreur de marquage : 403 owner-only, 409 état changé, 400 date hors bornes. */
export function markRefundedErrorMessage(error: unknown): string {
  return mutationErrorMessage(
    error,
    {
      [HTTP_FORBIDDEN]: i18n.t("refund:toast.mark_owner_only"),
      [HTTP_CONFLICT]: i18n.t("refund:toast.conflict"),
      [HTTP_BAD_REQUEST]: i18n.t("refund:mark.date_error"),
    },
    i18n.t("refund:toast.mark_error"),
  );
}
