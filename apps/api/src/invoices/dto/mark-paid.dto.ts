import { IsEnum, IsISO8601, IsOptional } from "class-validator";
import { InvoicePaymentMethod, type MarkInvoicePaidInput } from "@kessel/shared";

// DTO boundary D-13 : marquer une facture ISSUED payée hors Stripe. Dérive du contrat MarkInvoicePaidInput.
// Le ValidationPipe global (whitelist) strippe tout autre champ : statut et montants ne viennent jamais du client.
export class MarkInvoicePaidDto implements MarkInvoicePaidInput {
  // T-07-24 : date calendaire ISO 8601 stricte ; bornes (non futur, non antérieur à l'émission) au service.
  @IsOptional()
  @IsISO8601({ strict: true })
  paidAt?: string;

  @IsEnum(InvoicePaymentMethod)
  method!: InvoicePaymentMethod;
}
