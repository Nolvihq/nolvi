import { ApiError } from "@/shared/api/client";

// Logique pure de la carte « Email de test » (UI-SPEC Surface 7). Aucun accès DOM.

export const TEST_EMAIL_TITLE = "Email de test";
export const TEST_EMAIL_BODY = "Envoyez un email de test pour vérifier la configuration SMTP.";
export const SMTP_MISSING_BANNER =
  "SMTP non configuré. Les emails ne partent pas ; les liens restent copiables. Renseignez les variables SMTP_* du serveur, puis redémarrez l'API.";
export const TEST_EMAIL_GENERIC_ERROR = "Échec de l'envoi. Vérifiez la configuration SMTP ou réessayez.";
export const TEST_EMAIL_FORBIDDEN = "Seul le propriétaire peut envoyer un email de test.";

const HTTP_FORBIDDEN = 403;

export type TestEmailResult = { ok: true; to: string } | { ok: false; error: unknown };

export function testEmailResultMessage(result: TestEmailResult): string {
  if (result.ok) return `Email de test envoyé à ${result.to}.`;
  if (result.error instanceof ApiError && result.error.status === HTTP_FORBIDDEN) return TEST_EMAIL_FORBIDDEN;
  return TEST_EMAIL_GENERIC_ERROR;
}
