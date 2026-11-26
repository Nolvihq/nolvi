import type { ContactDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { isValidEmail, type MailLocale } from "@/entities/mail/model";

// Logique pure du dialog d'envoi (D-06.2/D-06.3, C-06, C-07). Copies de 01-UI-SPEC.md.
// Aucune copie ne contient le lien de paiement ni le détail SMTP (T-01-54).

const HTTP_PAYLOAD_TOO_LARGE = 413;

export type SendMode = "invoice" | "reminder";

// Libellés résolus à l'appel : une constante de module resterait figée dans la langue du chargement.
// Chaque langue d'envoi porte son nom écrit dans sa propre langue (catalogue `common`).
export const LOCALE_OPTIONS: ReadonlyArray<{ value: MailLocale; label: string }> = [
  {
    value: "fr",
    get label() {
      return i18n.t("common:language.fr_name");
    },
  },
  {
    value: "en",
    get label() {
      return i18n.t("common:language.en_name");
    },
  },
];

export interface SendForm {
  to: string;
  locale: MailLocale;
}
export type SendFormErrors = Partial<Record<"to", string>>;

/** Emails uniques et non vides des contacts rattachés au client de la facture. */
export function recipientOptions(
  contacts: ReadonlyArray<Pick<ContactDto, "email" | "clientOrgId">>,
  clientOrgId: string | null,
): string[] {
  if (!clientOrgId) return [];
  const emails = contacts
    .filter((contact) => contact.clientOrgId === clientOrgId)
    .map((contact) => contact.email.trim())
    .filter((email) => email !== "");
  return [...new Set(emails)];
}

/** Pré-rempli seulement s'il n'y a qu'un contact possible. */
export function initialRecipient(options: readonly string[]): string {
  return options.length === 1 ? options[0] : "";
}

export function validateSendForm(form: SendForm): SendFormErrors {
  return isValidEmail(form.to) ? {} : { to: i18n.t("invoice-payment:send.recipient.invalid") };
}

export function sendErrorMessage(error: unknown, mode: SendMode): string {
  if (error instanceof ApiError && error.status === HTTP_PAYLOAD_TOO_LARGE) {
    return i18n.t("invoice-payment:send.toast.pdf_too_large");
  }
  return mode === "invoice"
    ? i18n.t("invoice-payment:send.toast.invoice_error")
    : i18n.t("invoice-payment:send.toast.reminder_error");
}

export function invoiceSentToast(number: string, email: string): string {
  return i18n.t("invoice-payment:send.toast.invoice_sent", { number, email });
}

export function reminderSentToast(email: string): string {
  return i18n.t("invoice-payment:send.toast.reminder_sent", { email });
}

export interface SendDialogCopy {
  title: string;
  description: string;
  summary: string;
  submit: string;
  pending: string;
}

/** `paid` = aucun lien de paiement dans l'email (facture payée). */
export function sendDialogCopy(mode: SendMode, invoice: { number: string; paid: boolean }): SendDialogCopy {
  const { number, paid } = invoice;
  const pending = i18n.t("invoice-payment:send.pending");
  if (mode === "reminder") {
    return {
      title: i18n.t("invoice-payment:send.reminder.title", { number }),
      description: i18n.t("invoice-payment:send.reminder.description"),
      summary: i18n.t("invoice-payment:send.reminder.summary"),
      submit: i18n.t("invoice-payment:send.reminder.submit"),
      pending,
    };
  }
  return {
    title: i18n.t("invoice-payment:send.invoice.title", { number }),
    description: paid
      ? i18n.t("invoice-payment:send.invoice.description_paid")
      : i18n.t("invoice-payment:send.invoice.description_unpaid"),
    summary: paid
      ? i18n.t("invoice-payment:send.invoice.summary_paid", { number })
      : i18n.t("invoice-payment:send.invoice.summary_unpaid", { number }),
    submit: i18n.t("invoice-payment:send.invoice.submit"),
    pending,
  };
}
