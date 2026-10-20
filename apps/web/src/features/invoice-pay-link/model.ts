import { ApiError } from "@/shared/api/client";
import { parisDate } from "@/entities/invoice/model";

// Logique pure du dialog « Lien de paiement » (D-01 expiration, D-02 régénération). Aucun accès DOM.
// Copies de 01-UI-SPEC.md. Le lien lui-même n'apparaît jamais dans un message (T-01-45).

export const EXPIRING_SOON_DAYS = 7;
const MS_PER_DAY = 86_400_000;
const HTTP_CONFLICT = 409;

export const REGENERATE_SUCCESS_TOAST = "Nouveau lien créé. L'ancien lien est désactivé.";
export const REGENERATE_CONFLICT_TOAST = "Un paiement est en cours sur ce lien. Réessayez dans quelques minutes.";
export const REGENERATE_GENERIC_ERROR_TOAST = "Impossible de régénérer le lien. Réessayez.";

export const REGENERATE_TRIGGER_LABEL = "Régénérer le lien";
export const REGENERATE_CONFIRM_TITLE = "Régénérer le lien de paiement ?";
export const REGENERATE_CONFIRM_BODY =
  "L'ancien lien sera désactivé immédiatement : si vous l'avez déjà envoyé, votre client verra « Ce lien a expiré ». Un nouveau lien, valable 30 jours, sera créé.";
export const REGENERATE_CONFIRM_ACTION = "Régénérer le lien";
export const REGENERATE_CONFIRM_PENDING = "Régénération…";
export const REGENERATE_CONFIRM_CANCEL = "Conserver le lien actuel";

/** `Valable jusqu'au JJ/MM/AAAA.` (jour calendaire Europe/Paris). */
export function formatExpiry(expiresAt: string): string {
  const [year, month, day] = parisDate(new Date(expiresAt)).split("-");
  return `Valable jusqu'au ${day}/${month}/${year}.`;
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
  const base = formatExpiry(expiresAt);
  if (isExpiringSoon(expiresAt, now)) {
    return { tone: "amber", text: `Expire bientôt : ${base.charAt(0).toLowerCase()}${base.slice(1)}` };
  }
  return { tone: "neutral", text: base };
}

export function regenerateErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === HTTP_CONFLICT) return REGENERATE_CONFLICT_TOAST;
  return REGENERATE_GENERIC_ERROR_TOAST;
}
