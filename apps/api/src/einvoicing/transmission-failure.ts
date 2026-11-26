import { CONNECTION_REPLACED_EVENT_REASON } from "./einvoice-connection.service";

// Échecs jamais renvoyables : CONNECTION_REPLACED (l'envoi a pu aboutir sur l'ancien compte, doublon possible) et
// FILE_ALTERED (la copie figée ne correspond plus à son empreinte : un renvoi relirait le même objet et échouerait à
// l'identique). Dans les deux cas la correction passe par un avoir. Partagé par le renvoi (dispatch) et la lecture
// (canRetry), sans lien d'import entre les deux services.
export const NON_RETRYABLE_FAILURE_REASONS: readonly string[] = [CONNECTION_REPLACED_EVENT_REASON, "FILE_ALTERED"];

export function isNonRetryableFailureReason(reasonCode: string | null): boolean {
  return reasonCode !== null && NON_RETRYABLE_FAILURE_REASONS.includes(reasonCode);
}
