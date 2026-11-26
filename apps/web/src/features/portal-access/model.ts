import { MAIL_DISABLED_TOOLTIP } from "@/entities/mail/model";
import { i18n } from "@/shared/i18n";

// Logique pure du bloc « Accès portail » (UI-SPEC Surface 4). Aucun message ne contient le lien (T-01-73).
// Les messages sont résolus à l'appel, dans la langue active : une constante de module resterait figée à l'import.

// Référence française figée, lue par model.spec.ts : le texte affiché vient de organisations:portal_access.link_validity,
// résolu à l'appel par portalLinkValidity().
export const PORTAL_LINK_VALIDITY = "Le lien est valable 24 h."; // i18n-ignore: référence FR lue par la spec

export function portalLinkValidity(): string {
  return i18n.t("organisations:portal_access.link_validity");
}

export function portalSendFailedToast(): string {
  return i18n.t("organisations:portal_access.toast.send_failed");
}

export function portalIssueErrorToast(): string {
  return i18n.t("organisations:portal_access.toast.issue_failed");
}

export function portalSendDisabledReason(input: { mailDisabled: boolean; contactEmail: string | null }): string | null {
  if (input.mailDisabled) return MAIL_DISABLED_TOOLTIP;
  if (!input.contactEmail || input.contactEmail.trim() === "") return i18n.t("organisations:portal_access.no_email_reason");
  return null;
}

export function portalSendToast(input: { emailSent: boolean; email: string }): string {
  return input.emailSent
    ? i18n.t("organisations:portal_access.toast.sent", { email: input.email })
    : portalSendFailedToast();
}
