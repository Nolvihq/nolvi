import type { Prisma } from "@kessel/db";
import type { InvoiceDto } from "@kessel/shared";

// Couture d'émission : appelée DANS la transaction qui émet une facture, un avoir ou une facture d'acompte,
// juste après l'écriture du document émis et avant le COMMIT. Le domaine invoicing n'importe pas l'e-invoicing
// (MODULES.md) : l'implémentation est injectée par apps/api (orchestration inter-domaines), le jeton vaut
// « aucune implémentation » quand rien n'est câblé (@Optional).
//
// Contrat : le corps n'écrit que des lignes via `tx` (orgId explicite : la transaction n'est pas scopée) et ne
// fait AUCUN appel réseau ni opération lente (D-07). Une erreur levée annule l'émission entière : la facture
// reste en brouillon et le numéro n'est pas consommé.
export interface InvoiceIssuedHook {
  onIssued(tx: Prisma.TransactionClient, dto: InvoiceDto): Promise<void>;
}

// Jeton DI. Symbol + @Inject explicite : esbuild (build et vitest) n'émet pas design:paramtypes.
export const INVOICE_ISSUED_HOOK = Symbol("INVOICE_ISSUED_HOOK");
