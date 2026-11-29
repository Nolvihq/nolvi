import { i18n } from "@/shared/i18n";

// Logique pure de l'entité `mail` (D-07 statut SMTP, D-09 langue). Aucun accès DOM.
// Copies de 01-UI-SPEC.md (« État SMTP non configuré »), résolues à l'appel dans la langue active.

export type MailLocale = "fr" | "en";

// Références françaises figées, lues par les specs : le texte affiché vient de settings-branding:mail.*, résolu à
// l'appel par mailDisabledReason() et mailDisabledTooltip().
export const MAIL_DISABLED_REASON = "SMTP non configuré"; // i18n-ignore: référence FR lue par la spec
export const MAIL_DISABLED_TOOLTIP =
  // i18n-ignore: référence FR lue par les specs
  "SMTP non configuré : l'envoi d'emails est désactivé. Vous pouvez toujours copier le lien.";

export function mailDisabledReason(): string {
  return i18n.t("settings-branding:mail.disabled_reason");
}

export function mailDisabledTooltip(): string {
  return i18n.t("settings-branding:mail.disabled_tooltip");
}

// Pas de RFC complète : une aide UX. Le serveur (IsEmail) reste l'autorité.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

/** D-09 : langue de l'org si « en », sinon français. */
export function defaultMailLocale(orgLocale: string | null | undefined): MailLocale {
  return orgLocale === "en" ? "en" : "fr";
}

interface MailStatusState {
  isLoading?: boolean;
  isError?: boolean;
  data?: { configured: boolean };
}

/** Fail-closed : chargement, erreur ou statut inconnu désactivent l'envoi. */
export function isMailActionDisabled(status: MailStatusState): boolean {
  if (status.isLoading || status.isError) return true;
  return status.data?.configured !== true;
}
