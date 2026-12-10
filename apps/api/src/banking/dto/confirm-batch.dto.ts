import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsUUID } from "class-validator";
import { BANK_CONFIRM_BATCH_MAX, type ConfirmBankBatchInput } from "@nolvi/shared";

// DTO boundary serveur (V5 Input Validation, T-05-41) : dérive du contrat partagé ConfirmBankBatchInput. Le lot est
// borné (1 à 50 ids, sans doublon) : chaque id est validé l'un après l'autre sous verrou de facture.
export class ConfirmBatchDto implements ConfirmBankBatchInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(BANK_CONFIRM_BATCH_MAX)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  ids!: string[];
}
