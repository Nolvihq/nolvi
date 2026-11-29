// Paliers de l'envoi à la plateforme agréée (D-09, A4 : discrétion du plan 06-05). Constantes pures, sans E/S.

// Délai avant le nouvel essai, selon le nombre d'essais déjà faits : 1 min, 5 min, 30 min, 2 h, 6 h puis 24 h.
export const SUBMIT_BACKOFF_MS: readonly number[] = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000, 86_400_000];

// Au 8e essai réessayable, la transmission passe FAILED RETRIES_EXHAUSTED.
export const MAX_SUBMIT_ATTEMPTS = 8;

// Attente du Factur-X encore en cours de génération, mesurée depuis la mise en file.
export const FILE_WAIT_MS = 600_000;

// Régénérations du Factur-X tentées par l'envoi avant FAILED FILE_NOT_READY.
export const MAX_FILE_ATTEMPTS = 3;

// Lignes réclamées par passage du cron et durée du bail pris sur chacune.
export const CLAIM_BATCH = 20;
export const CLAIM_LEASE_MS = 300_000;

// Reprise d'une ligne dont le Factur-X n'est pas encore prêt : on revient une minute plus tard.
export const FILE_RECHECK_MS = 60_000;

// Indice borné au dernier palier : un essai au-delà du sixième reste à 24 h. 0 ou moins : premier palier.
export function nextAttemptDelayMs(attempts: number): number {
  const index = Math.min(Math.max(attempts, 1), SUBMIT_BACKOFF_MS.length) - 1;
  return SUBMIT_BACKOFF_MS[index];
}
