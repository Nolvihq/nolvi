import type { ContactDto } from "@kessel/shared";
import { ApiError } from "@/shared/api/client";
import { isValidEmail, type MailLocale } from "@/entities/mail/model";

// Logique pure du dialog d'envoi (D-06.2/D-06.3, C-06, C-07). Copies de 01-UI-SPEC.md.
// Aucune copie ne contient le lien de paiement ni le détail SMTP (T-01-54).

const HTTP_PAYLOAD_TOO_LARGE = 413;

export type SendMode = "invoice" | "reminder";

export const RECIPIENT_INVALID_MESSAGE = "Saisissez une adresse email valide.";
export const PDF_TOO_LARGE_TOAST =
  "Le PDF dépasse 10 Mo : copiez le lien de paiement et envoyez la facture manuellement.";
export const INVOICE_SEND_ERROR_TOAST = "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.";
export const REMINDER_SEND_ERROR_TOAST = "Impossible d'envoyer la relance. Réessayez.";

export const RECIPIENT_HELP = "Choisissez un contact du client ou saisissez une adresse.";
export const RECIPIENT_HELP_EMPTY = "Aucun contact enregistré pour ce client : saisissez une adresse.";

export const LOCALE_OPTIONS: ReadonlyArray<{ value: MailLocale; label: string }> = [
  { value: "fr", label: "Français" },
  { value: "en", label: "English" },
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
  return isValidEmail(form.to) ? {} : { to: RECIPIENT_INVALID_MESSAGE };
}

export function sendErrorMessage(error: unknown, mode: SendMode): string {
  if (error instanceof ApiError && error.status === HTTP_PAYLOAD_TOO_LARGE) return PDF_TOO_LARGE_TOAST;
  return mode === "invoice" ? INVOICE_SEND_ERROR_TOAST : REMINDER_SEND_ERROR_TOAST;
}

export function invoiceSentToast(number: string, email: string): string {
  return `Facture ${number} envoyée à ${email}.`;
}

export function reminderSentToast(email: string): string {
  return `Relance envoyée à ${email}.`;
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
  const attachments = `Pièces jointes : ${number}.pdf (Factur-X si disponible).`;
  const summary = paid ? attachments : `${attachments} Lien de paiement inclus.`;
  if (mode === "reminder") {
    return {
      title: `Relancer le client pour la facture ${number}`,
      description: "Le client recevra un rappel avec un lien de paiement valable 30 jours.",
      summary: "Le lien de paiement est inclus ; le PDF n'est pas joint.",
      submit: "Envoyer la relance",
      pending: "Envoi…",
    };
  }
  return {
    title: `Envoyer la facture ${number} par email`,
    description: paid
      ? "Le client recevra la facture en PDF."
      : "Le client recevra la facture en PDF et un lien de paiement valable 30 jours.",
    summary,
    submit: "Envoyer l'email",
    pending: "Envoi…",
  };
}
