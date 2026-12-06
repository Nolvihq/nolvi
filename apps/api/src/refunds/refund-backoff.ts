// Paliers et seuils du remboursement sur avoir (discrétion de CONTEXT). Constantes pures, sans E/S.

// Lignes réclamées par passage du cron et durée du bail pris sur chacune.
export const CLAIM_BATCH = 20;
export const CLAIM_LEASE_MS = 300_000;

// Délai avant le nouvel essai, selon le nombre d'essais déjà faits : 1 min, 5 min, 30 min, 2 h, 6 h.
// Somme d'environ 8,6 h : sous les 24 h de rétention des clés d'idempotence Stripe (C4), la même clé reste donc sûre.
export const RETRY_BACKOFF_MS: readonly number[] = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000];

// Au 6e essai réessayable, la ligne passe FAILED RETRIES_EXHAUSTED.
export const MAX_DISPATCH_ATTEMPTS = 6;

// Reprises périodiques : ligne BLOCKED (litige, débit SEPA non réglé), ligne PENDING, ligne SUCCEEDED surveillée.
export const BLOCKED_RECHECK_MS = 3_600_000;
export const PENDING_RECHECK_MS = 600_000;
export const SUCCEEDED_RECHECK_MS = 21_600_000;

// Un retour bancaire SEPA tardif reste possible 45 jours après le succès apparent (C1).
export const LATE_FAILURE_WINDOW_MS = 45 * 86_400_000;

// Fenêtre de remboursement : au-delà de 170 jours le paiement passe en MANUAL_REQUIRED (limite Stripe de 180 jours).
export const REFUND_WINDOW_DAYS = 170;

// Indice borné au dernier palier : un essai au-delà du cinquième reste à 6 h. 0 ou moins : premier palier.
export function nextAttemptDelayMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), RETRY_BACKOFF_MS.length) - 1;
  return RETRY_BACKOFF_MS[index];
}
