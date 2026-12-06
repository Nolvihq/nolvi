import type { Prisma } from "@nolvi/db";
import type { InvoiceDto } from "@nolvi/shared";

// Couture d'avoir (Phase 2, remboursement sur avoir, C7) : appelée DANS la transaction qui émet un avoir, après le
// crochet e-invoicing (INVOICE_ISSUED_HOOK) et avant le COMMIT. Jeton distinct : le domaine invoicing n'importe pas
// le domaine remboursement, l'implémentation est injectée par apps/api (orchestration inter-domaines) et le jeton
// vaut « aucune implémentation » quand rien n'est câblé (@Optional).
//
// Contrat :
// - le corps n'écrit que des lignes via `tx`, orgId explicite (la transaction n'est pas scopée), aucun appel réseau ;
// - une erreur SQL fait avorter TOUTE la transaction Postgres, même si l'erreur JS est attrapée : une implémentation
//   qui ne doit jamais bloquer l'avoir isole ses écritures derrière son propre SAVEPOINT puis ROLLBACK TO SAVEPOINT
//   en cas d'échec (RFD-05 : un échec côté remboursement ne défait jamais un avoir confirmé) ;
// - l'avoir ne porte pas `depositPaymentId` : le retrouver via `correctedInvoiceId`.
export interface CreditNoteIssuedHook {
  onIssued(tx: Prisma.TransactionClient, creditNote: InvoiceDto): Promise<void>;
}

// Jeton DI. Symbol + @Inject explicite : esbuild (build et vitest) n'émet pas design:paramtypes.
export const CREDIT_NOTE_ISSUED_HOOK = Symbol("CREDIT_NOTE_ISSUED_HOOK");
