import { MAIL_DISABLED_TOOLTIP } from "@/entities/mail/model";

// Logique pure du bloc « Accès portail » (UI-SPEC Surface 4). Aucun message ne contient le lien (T-01-73).

export const PORTAL_LINK_VALIDITY = "Le lien est valable 24 h.";
export const PORTAL_NO_EMAIL_REASON = "Ce contact n'a pas d'adresse email.";
export const PORTAL_SEND_FAILED_TOAST =
  "Impossible d'envoyer l'accès portail. Copiez le lien et transmettez-le manuellement.";
export const PORTAL_ISSUE_ERROR_TOAST = "Impossible de générer l'accès portail. Réessayez.";

export function portalSendDisabledReason(input: { mailDisabled: boolean; contactEmail: string | null }): string | null {
  if (input.mailDisabled) return MAIL_DISABLED_TOOLTIP;
  if (!input.contactEmail || input.contactEmail.trim() === "") return PORTAL_NO_EMAIL_REASON;
  return null;
}

export function portalSendToast(input: { emailSent: boolean; email: string }): string {
  return input.emailSent ? `Accès portail envoyé à ${input.email}.` : PORTAL_SEND_FAILED_TOAST;
}
