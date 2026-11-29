// Délais d'un export, seule définition : isolés du service pour que le runner (qui plafonne une tâche à la
// péremption) et le service (qui l'applique aux lignes en base) les partagent sans import circulaire.

// Durée maximale d'une génération ; au-delà, un export PENDING ou RUNNING est considéré comme mort.
export const GENERATION_TIMEOUT_MS = 15 * 60_000;
// Attente maximale du règlement d'un envoi après sa destruction, avant de retirer l'objet partiel.
export const UPLOAD_SETTLE_GRACE_MS = 5_000;
// Durée maximale d'attente de l'email de fin : un SMTP muet ne doit pas geler la file (une génération à la fois).
export const MAIL_TIMEOUT_MS = 30_000;
// Marge de péremption : stat de l'archive, lecture pour la pièce jointe et transitions de statut, entre la fin de
// la génération et la fin de l'envoi.
const STALE_MARGIN_MS = 60_000;

export interface ExportTiming {
  generationTimeoutMs: number;
  uploadSettleGraceMs: number;
  mailTimeoutMs: number;
}

/**
 * Durée au bout de laquelle un export PENDING/RUNNING est périmé (processus mort) : génération, grâce de l'envoi,
 * envoi de l'email (l'export mensuel reste RUNNING pendant son envoi) et marge. Seule définition : la demande
 * d'export, la relance, la récupération au démarrage, la garde de la suppression d'org et le plafond du runner
 * l'utilisent toutes.
 */
export function staleAfterMs(timing: ExportTiming): number {
  return timing.generationTimeoutMs + timing.uploadSettleGraceMs + timing.mailTimeoutMs + STALE_MARGIN_MS;
}

/** Péremption avec les durées de production (la récupération au démarrage n'a pas besoin d'une instance de service). */
export const EXPORT_STALE_AFTER_MS = staleAfterMs({
  generationTimeoutMs: GENERATION_TIMEOUT_MS,
  uploadSettleGraceMs: UPLOAD_SETTLE_GRACE_MS,
  mailTimeoutMs: MAIL_TIMEOUT_MS,
});
