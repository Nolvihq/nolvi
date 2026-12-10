import { IsOptional, IsUUID } from "class-validator";
import type { ConfirmBankTransactionInput } from "@nolvi/shared";

// DTO boundary serveur (V5 Input Validation, T-05-07) : dérive du contrat partagé ConfirmBankTransactionInput.
// Validé par le ValidationPipe global (whitelist) : tout champ hors DTO est retiré, donc le statut, l'org et le montant
// ne viennent jamais du client ; seule la facture choisie peut être indiquée.
export class ConfirmTransactionDto implements ConfirmBankTransactionInput {
  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}
