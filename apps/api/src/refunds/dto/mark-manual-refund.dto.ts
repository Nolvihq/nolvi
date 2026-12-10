import { IsEnum, IsISO8601, IsOptional, IsString, MaxLength } from "class-validator";
import { InvoicePaymentMethod, type MarkRefundManualInput } from "@nolvi/shared";

// DTO boundary D-19 : marquer un remboursement comme fait hors Stripe. Dérive du contrat MarkRefundManualInput.
// Le ValidationPipe global (whitelist) retire tout autre champ : statut et montant ne viennent jamais du client.
export class MarkManualRefundDto implements MarkRefundManualInput {
  // T-02-30 : date calendaire ISO 8601 stricte ; bornes (pas dans le futur, pas avant l'émission de l'avoir) au service.
  @IsISO8601({ strict: true })
  date!: string;

  @IsEnum(InvoicePaymentMethod)
  method!: InvoicePaymentMethod;

  @IsOptional()
  @IsString()
  // 500 caractères : même borne que le Textarea du dialogue (UI-SPEC, D-19).
  @MaxLength(500)
  note?: string;
}
