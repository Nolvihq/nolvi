import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";

// Logique pure de la carte « Email de test » (UI-SPEC Surface 7). Aucun accès DOM.
// Les textes sont lus à l'appel dans la langue active.

// Référence française figée, lue par model.spec.ts : le texte affiché vient de settings-branding:test_email.smtp_missing,
// résolu à l'appel par smtpMissingBanner().
export const SMTP_MISSING_BANNER =
  // i18n-ignore: référence FR lue par la spec
  "SMTP non configuré. Les emails ne partent pas ; les liens restent copiables. Renseignez les variables SMTP_* du serveur, puis redémarrez l'API.";

export function testEmailTitle(): string {
  return i18n.t("settings-branding:test_email.title");
}

export function testEmailBody(): string {
  return i18n.t("settings-branding:test_email.body");
}

export function smtpMissingBanner(): string {
  return i18n.t("settings-branding:test_email.smtp_missing");
}

export function invalidEmailMessage(): string {
  return i18n.t("settings-branding:test_email.invalid_email");
}

const HTTP_FORBIDDEN = 403;

export type TestEmailResult = { ok: true; to: string } | { ok: false; error: unknown };

export function testEmailResultMessage(result: TestEmailResult): string {
  if (result.ok) return i18n.t("settings-branding:test_email.sent", { to: result.to });
  if (result.error instanceof ApiError && result.error.status === HTTP_FORBIDDEN) {
    return i18n.t("settings-branding:test_email.forbidden");
  }
  return i18n.t("settings-branding:test_email.generic_error");
}
