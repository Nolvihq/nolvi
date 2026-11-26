import { ApiError } from "@/shared/api/client";
import { i18n } from "@/shared/i18n";
import { formatDate } from "@/shared/lib/format";

// Logique pure du dialog « Lien de paiement » (D-01 expiration, D-02 régénération). Aucun accès DOM.
// Copies de 01-UI-SPEC.md. Le lien lui-même n'apparaît jamais dans un message (T-01-45).

export const EXPIRING_SOON_DAYS = 7;
const MS_PER_DAY = 86_400_000;
const HTTP_CONFLICT = 409;

/** `Valable jusqu'au JJ/MM/AAAA.` en français, `Valid until DD/MM/YYYY.` en anglais (jour calendaire Europe/Paris). */
export function formatExpiry(expiresAt: string): string {
  return i18n.t("invoice-payment:pay_link.valid_until", { date: formatDate(expiresAt) });
}

/** Vrai si l'expiration est dans le futur et à moins de 7 jours (C-05). */
export function isExpiringSoon(expiresAt: string, now: Date): boolean {
  const remainingMs = new Date(expiresAt).getTime() - now.getTime();
  return remainingMs > 0 && remainingMs < EXPIRING_SOON_DAYS * MS_PER_DAY;
}

export interface ExpiryMessage {
  tone: "amber" | "neutral";
  text: string;
}

export function expiryMessage(expiresAt: string, now: Date): ExpiryMessage {
  if (isExpiringSoon(expiresAt, now)) {
    return {
      tone: "amber",
      text: i18n.t("invoice-payment:pay_link.expires_soon", { date: formatDate(expiresAt) }),
    };
  }
  return { tone: "neutral", text: formatExpiry(expiresAt) };
}

export function regenerateErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === HTTP_CONFLICT) {
    return i18n.t("invoice-payment:pay_link.toast.conflict");
  }
  return i18n.t("invoice-payment:pay_link.toast.generic_error");
}
