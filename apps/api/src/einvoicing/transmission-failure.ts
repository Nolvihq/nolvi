import { forOrg } from "@kessel/db";
import { InvoiceDocType, InvoiceStatus } from "@kessel/shared";
import { CONNECTION_REPLACED_EVENT_REASON } from "./einvoice-connection.service";

// Échecs jamais renvoyables : CONNECTION_REPLACED (l'envoi a pu aboutir sur l'ancien compte, doublon possible) et
// FILE_ALTERED (la copie figée ne correspond plus à son empreinte : un renvoi relirait le même objet et échouerait à
// l'identique). Dans les deux cas la correction passe par un avoir. Partagé par le renvoi (dispatch) et la lecture
// (canRetry), sans lien d'import entre les deux services.
export const NON_RETRYABLE_FAILURE_REASONS: readonly string[] = [CONNECTION_REPLACED_EVENT_REASON, "FILE_ALTERED"];

export function isNonRetryableFailureReason(reasonCode: string | null): boolean {
  return reasonCode !== null && NON_RETRYABLE_FAILURE_REASONS.includes(reasonCode);
}

// Un avoir émis corrige cette facture. Un avoir dont l'origine n'a jamais été acceptée n'est pas transmis
// (CORRECTS_UNACCEPTED) : renvoyer ensuite l'origine la ferait accepter par la PA sans son avoir. Une facture déjà
// créditée ne se renvoie donc plus. Un avoir en brouillon n'a pas encore été classé : il ne bloque rien.
export async function hasIssuedCreditNote(orgId: string, invoiceId: string): Promise<boolean> {
  const creditNote = await forOrg(orgId).invoice.findFirst({
    where: { correctedInvoiceId: invoiceId, docType: InvoiceDocType.CREDIT_NOTE, status: { not: InvoiceStatus.DRAFT } },
    select: { id: true },
  });
  return creditNote !== null;
}
